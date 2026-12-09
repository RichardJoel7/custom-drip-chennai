-- Custom Drip Chennai — customer email queue
-- Run in the Supabase SQL Editor AFTER 0021_account_safe_checkout.sql (staging first, then live).
--
-- Order emails (payment confirmed, shipped) no longer go out the moment an admin clicks: each one
-- becomes a row here, and the website sends them one at a time, a few seconds apart, with a daily
-- cap — so marking 40 orders shipped at once can't trip Gmail's sending limits. A row holds only
-- which order and which email; the email itself is written from the order when it's sent, so a
-- corrected tracking number is what the customer sees.
--
-- Only the website's server (service role) writes here. Admins can read it, for the queue status
-- shown on the Orders page.

begin;

create table if not exists email_queue (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  kind text not null check (kind in ('payment_confirmed', 'shipped')),
  -- pending: waiting its turn; sending: being sent right now; sent; failed: gave up after retries
  -- or the address bounced; skipped: no longer applies (e.g. the order was moved back from
  -- shipped before its email went out) or this site doesn't send email (staging)
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  last_error text check (last_error is null or length(last_error) <= 500),
  send_after timestamptz not null default now(),
  locked_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists email_queue_due_idx on email_queue (send_after) where status = 'pending';
create index if not exists email_queue_order_idx on email_queue (order_id, kind);
create index if not exists email_queue_sent_idx on email_queue (sent_at) where status = 'sent';

alter table email_queue enable row level security;

drop policy if exists email_queue_admin_select on email_queue;
create policy email_queue_admin_select on email_queue
  for select using (is_admin());

commit;

notify pgrst, 'reload schema';
