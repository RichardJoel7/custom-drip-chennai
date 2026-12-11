import "server-only";
import { after } from "next/server";
import type { Transporter } from "nodemailer";
import { getEmailTransporter } from "@/lib/email/gmail";
import { createAdminClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { isStaging } from "@/lib/utils/app-env";
import { deliverOrderEmail, type NotifiableOrder, type OrderEmailKind } from "@/services/notifications";
import type { OrderStatus, PaymentStatus } from "@/types";

// "*" so the Cash on Delivery columns (0023) come along once they exist, without breaking before.
const ORDER_FOR_EMAIL = "*";

// Customer emails go into the email_queue table (0022) and are sent from there one at a time, a
// few seconds apart, with a daily cap — so a bulk "mark shipped" can't flood the shop's Gmail.
//
// Sending runs on this server right after a response goes out: when emails are queued, and on
// every admin Dashboard / Orders visit. The table is what makes it reliable: if the server
// restarts mid-way, whatever wasn't sent is still there and goes out on the next run.

/** The gap between two emails. */
const SEND_GAP_MS = 5_000;
/** A regular Gmail account may email about 500 people a day; stay well under that. */
const DAILY_LIMIT = 400;
const MAX_ATTEMPTS = 5;
/** A row left "sending" this long means the server stopped mid-send: try it again. */
const STALE_SENDING_MS = 10 * 60_000;
/** One run stops after this long; the next one carries on. */
const MAX_RUN_MS = 10 * 60_000;
/** Failed emails shown on the Orders page (and retried by its button) are the ones this recent. */
export const FAILED_EMAIL_WINDOW_DAYS = 14;
const KEEP_HISTORY_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;

type Db = ReturnType<typeof createAdminClient>;
type QueueJob = { id: string; order_id: string; kind: OrderEmailKind; attempts: number };
type QueueOrder = NotifiableOrder & { payment_status: PaymentStatus; order_status: OrderStatus };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `task` once the current response has been sent (or straight away outside a request). */
function runAfterResponse(task: () => Promise<void>) {
  const safe = () => task().catch((error) => console.error("email queue:", error));
  try {
    after(safe);
  } catch {
    void safe();
  }
}

/**
 * Queues one email of `kind` for each order and starts sending after this response. An order that
 * already has the same email waiting gets it once. Returns how many orders will be emailed.
 */
export async function queueOrderEmails(kind: OrderEmailKind, orderIds: string[]): Promise<number> {
  const ids = [...new Set(orderIds)];
  if (ids.length === 0) return 0;
  const supabase = createAdminClient();

  // asked 100 ids at a time, so a big bulk update doesn't make one over-long request
  const lookups = await Promise.all(
    Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) =>
      supabase
        .from("email_queue")
        .select("order_id")
        .eq("kind", kind)
        .eq("status", "pending")
        .in("order_id", ids.slice(i * 100, i * 100 + 100))
    )
  );
  const lookupError = lookups.find((lookup) => lookup.error)?.error ?? null;
  const waiting = lookups.flatMap((lookup) => lookup.data ?? []);

  if (lookupError) {
    // 0022_email_queue.sql isn't on this database yet: send without the table, still spaced out.
    console.error("email queue unavailable, sending directly:", lookupError.message);
    runAfterResponse(() => sendWithoutQueue(kind, ids));
    return ids.length;
  }

  const alreadyWaiting = new Set(((waiting ?? []) as { order_id: string }[]).map((row) => row.order_id));
  const fresh = ids.filter((id) => !alreadyWaiting.has(id));
  if (fresh.length > 0) {
    const { error } = await supabase.from("email_queue").insert(fresh.map((order_id) => ({ order_id, kind })));
    if (error) {
      console.error("email queue insert failed, sending directly:", error.message);
      runAfterResponse(() => sendWithoutQueue(kind, fresh));
      return ids.length;
    }
  }

  kickEmailQueue();
  return ids.length;
}

/** Sends whatever is waiting, after the current response. Cheap when nothing is. */
export function kickEmailQueue() {
  runAfterResponse(drainEmailQueue);
}

// One sending loop per server process; the row claim below also stops two processes double-sending.
let running: Promise<void> | null = null;

export function drainEmailQueue(): Promise<void> {
  running ??= drain().finally(() => {
    running = null;
  });
  return running;
}

async function drain() {
  const supabase = createAdminClient();
  const transporter = getEmailTransporter();

  await supabase
    .from("email_queue")
    .update({ status: "pending", locked_at: null })
    .eq("status", "sending")
    .lt("locked_at", new Date(Date.now() - STALE_SENDING_MS).toISOString());

  const { count: sentLastDay, error } = await supabase
    .from("email_queue")
    .select("id", { count: "exact", head: true })
    .eq("status", "sent")
    .gte("sent_at", new Date(Date.now() - DAY_MS).toISOString());
  if (error) return; // no queue table on this database

  let sentToday = sentLastDay ?? 0;
  let sentThisRun = 0;
  let lastSendAt = 0;
  const started = Date.now();

  while (Date.now() - started < MAX_RUN_MS && sentToday < DAILY_LIMIT) {
    const job = await claimNextJob(supabase);
    if (!job) break;

    const { data } = await supabase
      .from("orders")
      .select(ORDER_FOR_EMAIL)
      .eq("id", job.order_id)
      .maybeSingle();
    const order = data as QueueOrder | null;

    const skipReason = whyNotSend(job.kind, order, transporter);
    if (skipReason || !order || !transporter) {
      await finishJob(supabase, job.id, { status: "skipped", last_error: skipReason });
      continue;
    }

    const wait = lastSendAt + SEND_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);

    try {
      await deliverOrderEmail(transporter, job.kind, order);
      lastSendAt = Date.now();
      sentToday += 1;
      sentThisRun += 1;
      await finishJob(supabase, job.id, { status: "sent", sent_at: new Date().toISOString(), last_error: null });
    } catch (sendError) {
      lastSendAt = Date.now();
      const failure = describeFailure(sendError);
      const attempts = job.attempts + 1;
      if (failure.permanent || attempts >= MAX_ATTEMPTS) {
        await finishJob(supabase, job.id, { status: "failed", attempts, last_error: failure.message });
      } else {
        const retryIn = Math.max(failure.retryAfterMs ?? 0, [5, 15, 60, 180][attempts - 1] * 60_000);
        await finishJob(supabase, job.id, {
          status: "pending",
          attempts,
          last_error: failure.message,
          locked_at: null,
          send_after: new Date(Date.now() + retryIn).toISOString(),
        });
      }
      // Gmail is limiting us, or the login/connection is broken: give it a rest instead of
      // failing every other email in the queue too.
      if (failure.pauseQueue) break;
    }
  }

  if (sentThisRun > 0) {
    await supabase
      .from("email_queue")
      .delete()
      .in("status", ["sent", "skipped"])
      .lt("created_at", new Date(Date.now() - KEEP_HISTORY_DAYS * DAY_MS).toISOString());
  }
}

/** The next email that's due, marked "sending" so no other run picks it up too. */
async function claimNextJob(supabase: Db): Promise<QueueJob | null> {
  const { data } = await supabase
    .from("email_queue")
    .select("id, order_id, kind, attempts")
    .eq("status", "pending")
    .lte("send_after", new Date().toISOString())
    .order("send_after")
    .order("created_at")
    .limit(5);

  for (const row of (data ?? []) as QueueJob[]) {
    const { data: claimed } = await supabase
      .from("email_queue")
      .update({ status: "sending", locked_at: new Date().toISOString() })
      .eq("id", row.id)
      .eq("status", "pending")
      .select("id");
    if (claimed && claimed.length > 0) return row;
  }
  return null;
}

async function finishJob(supabase: Db, id: string, fields: Record<string, unknown>) {
  await supabase.from("email_queue").update(fields).eq("id", id);
}

/** Why this email shouldn't go out (any more), or null to send it. */
function whyNotSend(kind: OrderEmailKind, order: QueueOrder | null, transporter: Transporter | null): string | null {
  if (!transporter) {
    return isStaging
      ? "The staging site never emails customers."
      : "Email isn't set up on this site (GMAIL_USER / GMAIL_APP_PASSWORD).";
  }
  if (!order) return "The order no longer exists.";
  if (!order.email) return "The order has no email address.";
  if (kind === "payment_confirmed") {
    if (order.payment_status !== "paid") return "The payment isn't marked paid any more.";
    if (order.order_status === "cancelled") return "The order was cancelled.";
  }
  if (kind === "shipped" && order.order_status !== "shipped") return "The order isn't marked shipped any more.";
  return null;
}

function describeFailure(error: unknown): {
  message: string;
  permanent: boolean;
  pauseQueue: boolean;
  retryAfterMs?: number;
} {
  const err = error as { code?: string; responseCode?: number; message?: string };
  const message = (err.message ?? String(error)).slice(0, 500);
  const code = err.responseCode;
  // Gmail's own sending limits ("421 4.7.0 Try again later", "550 5.4.5 Daily user sending limit exceeded")
  const limited = code === 421 || code === 454 || /5\.4\.5|rate|limit|quota|try again later/i.test(message);
  const loginOrNetwork =
    err.code === "EAUTH" || code === 535 || ["ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS"].includes(err.code ?? "");
  // Any other 5xx is about this address (doesn't exist, mailbox disabled): retrying won't help.
  const permanent = !limited && !loginOrNetwork && typeof code === "number" && code >= 500;
  return {
    message,
    permanent,
    pauseQueue: limited || loginOrNetwork,
    retryAfterMs: limited ? 60 * 60_000 : undefined,
  };
}

/** Before 0022 is run on a database: send straight from the orders, still spaced out. */
async function sendWithoutQueue(kind: OrderEmailKind, orderIds: string[]) {
  const transporter = getEmailTransporter();
  if (!transporter) return;
  const supabase = createAdminClient();
  const { data } = await supabase.from("orders").select(ORDER_FOR_EMAIL).in("id", orderIds);
  const orders = (data ?? []) as NotifiableOrder[];
  for (const [index, order] of orders.entries()) {
    if (index > 0) await sleep(SEND_GAP_MS);
    if (!order.email) continue;
    try {
      await deliverOrderEmail(transporter, kind, order);
    } catch (error) {
      console.error(`order email (${kind}) to ${order.order_number} failed:`, error);
    }
  }
}

export interface FailedEmail {
  id: string;
  kind: OrderEmailKind;
  error: string | null;
  orderId: string;
  orderNumber: string;
}

export interface EmailQueueSummary {
  /** False until 0022_email_queue.sql has been run on this database. */
  ready: boolean;
  waiting: number;
  sentToday: number;
  failed: FailedEmail[];
}

/** For the admin pages (RLS: admins only). */
export async function getEmailQueueSummary(): Promise<EmailQueueSummary> {
  const supabase = await createServerSupabaseClient();
  const [waitingRes, sentRes, failedRes] = await Promise.all([
    supabase.from("email_queue").select("id", { count: "exact", head: true }).in("status", ["pending", "sending"]),
    supabase
      .from("email_queue")
      .select("id", { count: "exact", head: true })
      .eq("status", "sent")
      .gte("sent_at", new Date(Date.now() - DAY_MS).toISOString()),
    supabase
      .from("email_queue")
      .select("id, kind, last_error, order_id, orders ( order_number )")
      .eq("status", "failed")
      .gte("created_at", new Date(Date.now() - FAILED_EMAIL_WINDOW_DAYS * DAY_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(20),
  ]);

  if (waitingRes.error) return { ready: false, waiting: 0, sentToday: 0, failed: [] };

  type FailedRow = {
    id: string;
    kind: OrderEmailKind;
    last_error: string | null;
    order_id: string;
    orders: { order_number?: string } | { order_number?: string }[] | null;
  };
  const failed = ((failedRes.data ?? []) as FailedRow[]).map((row) => {
    const order = Array.isArray(row.orders) ? row.orders[0] : row.orders;
    return {
      id: row.id,
      kind: row.kind,
      error: row.last_error ?? null,
      orderId: row.order_id,
      orderNumber: order?.order_number ?? "Order",
    };
  });

  return { ready: true, waiting: waitingRes.count ?? 0, sentToday: sentRes.count ?? 0, failed };
}

/** Puts the recent failed emails back in the queue (the caller checks the admin). */
export async function retryFailedEmails(): Promise<void> {
  const supabase = createAdminClient();
  await supabase
    .from("email_queue")
    .update({ status: "pending", attempts: 0, last_error: null, locked_at: null, send_after: new Date().toISOString() })
    .eq("status", "failed")
    .gte("created_at", new Date(Date.now() - FAILED_EMAIL_WINDOW_DAYS * DAY_MS).toISOString());
  kickEmailQueue();
}
