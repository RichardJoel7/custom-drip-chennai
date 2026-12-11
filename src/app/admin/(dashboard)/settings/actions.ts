"use server";

import { revalidatePath } from "next/cache";
import { refreshCatalog } from "@/lib/cache";
import { sendTestEmail } from "@/lib/email/gmail";
import { requireAdmin } from "@/lib/supabase/require-admin";

export interface SettingsInput {
  storeName: string;
  instagramUrl: string;
  contactNumber: string;
  whatsappNumber: string;
  upiId: string;
  upiDisplayName: string;
  upiQrImageUrl: string;
  standardShippingFee: number;
  freeShippingThreshold: number;
  /** Cash on Delivery; only sent once 0023_cash_on_delivery.sql has added its columns. */
  cod?: { enabled: boolean; fee: number; advance: number };
  /** The registered address printed on tax invoices; only sent once 0025_invoices.sql has run. */
  invoiceAddress?: string;
}

export async function updateSettings(input: SettingsInput): Promise<{ error?: string }> {
  const { supabase } = await requireAdmin();

  if (!input.storeName.trim()) return { error: "Store name can't be empty." };
  if (!(input.standardShippingFee >= 0)) return { error: "Enter a valid shipping fee." };
  if (!(input.freeShippingThreshold >= 0)) return { error: "Enter a valid free shipping threshold." };
  if (input.cod) {
    const { fee, advance } = input.cod;
    if (!(fee >= 0 && fee <= 5000)) return { error: "Enter a valid COD charge (₹0 to ₹5,000)." };
    if (!(advance >= 0 && advance <= 5000)) return { error: "Enter a valid COD advance (₹0 to ₹5,000)." };
    // something has to be paid online, or a COD order could never be confirmed
    if (fee + advance < 1) return { error: "The COD charge and advance together must be at least ₹1." };
  }
  if (input.invoiceAddress !== undefined && input.invoiceAddress.trim().length > 500) {
    return { error: "Keep the invoice address under 500 characters." };
  }

  const { error } = await supabase
    .from("settings")
    .update({
      store_name: input.storeName.trim(),
      instagram_url: input.instagramUrl.trim(),
      contact_number: input.contactNumber.trim() || null,
      whatsapp_number: input.whatsappNumber.trim() || null,
      upi_id: input.upiId.trim() || null,
      upi_display_name: input.upiDisplayName.trim() || null,
      upi_qr_image_url: input.upiQrImageUrl || null,
      standard_shipping_fee: input.standardShippingFee,
      free_shipping_threshold: input.freeShippingThreshold,
      ...(input.cod
        ? { cod_enabled: input.cod.enabled, cod_fee: input.cod.fee, cod_advance: input.cod.advance }
        : {}),
      ...(input.invoiceAddress !== undefined ? { invoice_address: input.invoiceAddress.trim() || null } : {}),
    })
    .eq("id", 1);

  if (error) {
    console.error("updateSettings failed:", error);
    return { error: "Something went wrong while saving settings. Please try again." };
  }

  refreshCatalog();
  revalidatePath("/", "layout");
  return {};
}

/** Sends a test email to the signed-in admin, to prove this server can reach Gmail. */
export async function sendAdminTestEmail(): Promise<{ error?: string; sentTo?: string }> {
  const { admin } = await requireAdmin();
  if (!admin.email) return { error: "Your admin account has no email address." };
  const { error } = await sendTestEmail(admin.email);
  return error ? { error } : { sentTo: admin.email };
}
