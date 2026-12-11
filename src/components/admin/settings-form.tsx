"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, Label, FieldError, Textarea } from "@/components/ui/input";
import { SingleImageUploader } from "@/components/admin/single-image-uploader";
import { updateSettings } from "@/app/admin/(dashboard)/settings/actions";
import { codTerms } from "@/lib/payments/cod";
import { formatPrice } from "@/lib/utils/format";
import type { Settings } from "@/types";

export function SettingsForm({ settings }: { settings: Settings }) {
  const [storeName, setStoreName] = useState(settings.store_name);
  const [instagramUrl, setInstagramUrl] = useState(settings.instagram_url);
  const [contactNumber, setContactNumber] = useState(settings.contact_number ?? "");
  const [whatsappNumber, setWhatsappNumber] = useState(settings.whatsapp_number ?? "");
  const [upiId, setUpiId] = useState(settings.upi_id ?? "");
  const [upiDisplayName, setUpiDisplayName] = useState(settings.upi_display_name ?? "");
  const [upiQrImageUrl, setUpiQrImageUrl] = useState(settings.upi_qr_image_url ?? "");
  const [standardShippingFee, setStandardShippingFee] = useState(String(settings.standard_shipping_fee));
  const [freeShippingThreshold, setFreeShippingThreshold] = useState(
    String(settings.free_shipping_threshold)
  );
  // Cash on Delivery: its columns exist once 0023_cash_on_delivery.sql has run
  const codReady = settings.cod_enabled !== undefined;
  const [codEnabled, setCodEnabled] = useState(settings.cod_enabled ?? false);
  const [codFee, setCodFee] = useState(String(settings.cod_fee ?? 100));
  const [codAdvance, setCodAdvance] = useState(String(settings.cod_advance ?? 200));
  // Tax invoices: the column exists once 0025_invoices.sql has run
  const invoiceReady = settings.invoice_address !== undefined;
  const [invoiceAddress, setInvoiceAddress] = useState(settings.invoice_address ?? "");
  // what a ₹599 tee costs with COD, with the numbers as typed
  const codExample = codTerms(599, {
    ...settings,
    cod_enabled: true,
    cod_fee: Number(codFee) || 0,
    cod_advance: Number(codAdvance) || 0,
  });

  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    setError(null);
    setSaved(false);
    setSaving(true);

    const result = await updateSettings({
      storeName,
      instagramUrl,
      contactNumber,
      whatsappNumber,
      upiId,
      upiDisplayName,
      upiQrImageUrl,
      standardShippingFee: Number(standardShippingFee) || 0,
      freeShippingThreshold: Number(freeShippingThreshold) || 0,
      ...(codReady
        ? { cod: { enabled: codEnabled, fee: Number(codFee) || 0, advance: Number(codAdvance) || 0 } }
        : {}),
      ...(invoiceReady ? { invoiceAddress } : {}),
    });

    setSaving(false);
    if (result.error) setError(result.error);
    else setSaved(true);
  }

  return (
    <div className="max-w-xl space-y-10">
      <section>
        <h2 className="font-display text-xl tracking-wide">STORE</h2>
        <div className="mt-4 space-y-4">
          <div>
            <Label htmlFor="storeName">Brand Name</Label>
            <Input id="storeName" value={storeName} onChange={(e) => setStoreName(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="instagramUrl">Instagram URL</Label>
            <Input id="instagramUrl" value={instagramUrl} onChange={(e) => setInstagramUrl(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="contactNumber">Contact Number</Label>
            <Input id="contactNumber" value={contactNumber} onChange={(e) => setContactNumber(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="whatsappNumber">WhatsApp Number</Label>
            <Input id="whatsappNumber" value={whatsappNumber} onChange={(e) => setWhatsappNumber(e.target.value)} />
          </div>
        </div>
      </section>

      <section>
        <h2 className="font-display text-xl tracking-wide">PAYMENT (UPI)</h2>
        <div className="mt-4 space-y-4">
          <div>
            <Label htmlFor="upiId">UPI ID</Label>
            <Input id="upiId" value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="customdrip@upi" />
          </div>
          <div>
            <Label htmlFor="upiDisplayName">UPI Display Name</Label>
            <Input
              id="upiDisplayName"
              value={upiDisplayName}
              onChange={(e) => setUpiDisplayName(e.target.value)}
              placeholder="Custom Drip Chennai"
            />
          </div>
          <div>
            <Label>UPI QR Code</Label>
            <SingleImageUploader
              storageFolder="settings/upi-qr"
              imageUrl={upiQrImageUrl}
              onChange={setUpiQrImageUrl}
              label="QR Code"
            />
          </div>
        </div>
      </section>

      <section>
        <h2 className="font-display text-xl tracking-wide">SHIPPING</h2>
        <div className="mt-4 space-y-4">
          <div>
            <Label htmlFor="standardShippingFee">Standard Shipping Fee (₹)</Label>
            <Input
              id="standardShippingFee"
              inputMode="decimal"
              value={standardShippingFee}
              onChange={(e) => setStandardShippingFee(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="freeShippingThreshold">Free Shipping Above (₹)</Label>
            <Input
              id="freeShippingThreshold"
              inputMode="decimal"
              value={freeShippingThreshold}
              onChange={(e) => setFreeShippingThreshold(e.target.value)}
            />
          </div>
        </div>
      </section>

      <section>
        <h2 className="font-display text-xl tracking-wide">CASH ON DELIVERY</h2>
        {codReady ? (
          <div className="mt-4 space-y-4">
            <label className="flex cursor-pointer items-start gap-3 border border-border p-4">
              <input
                type="checkbox"
                checked={codEnabled}
                onChange={(e) => setCodEnabled(e.target.checked)}
                className="mt-0.5 h-5 w-5 flex-none cursor-pointer accent-foreground"
              />
              <span>
                <span className="block text-sm font-semibold">Offer Cash on Delivery at checkout</span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  For shop tees only — never for Customize Yourself tees. Needs online payments (Cashfree), since the
                  advance is paid online.
                </span>
              </span>
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="codFee">COD Charge (₹)</Label>
                <Input id="codFee" inputMode="decimal" value={codFee} onChange={(e) => setCodFee(e.target.value)} />
                <p className="mt-1 text-xs text-muted-foreground">Added to the order total.</p>
              </div>
              <div>
                <Label htmlFor="codAdvance">Advance (₹)</Label>
                <Input
                  id="codAdvance"
                  inputMode="decimal"
                  value={codAdvance}
                  onChange={(e) => setCodAdvance(e.target.value)}
                />
                <p className="mt-1 text-xs text-muted-foreground">Paid online with the COD charge.</p>
              </div>
            </div>
            {codExample && (
              <p className="bg-muted px-4 py-3 text-sm">
                Example: a {formatPrice(599)} tee costs <b>{formatPrice(codExample.total)}</b> with COD —{" "}
                <b>{formatPrice(codExample.payNow)}</b> paid online now, <b>{formatPrice(codExample.onDelivery)}</b>{" "}
                collected on delivery. Prepaid stays {formatPrice(599)}.
              </p>
            )}
          </div>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">
            Run <code className="font-mono">supabase/migrations/0023_cash_on_delivery.sql</code> in the Supabase SQL
            Editor to turn on Cash on Delivery.
          </p>
        )}
      </section>

      <section>
        <h2 className="font-display text-xl tracking-wide">TAX INVOICES</h2>
        {invoiceReady ? (
          <div className="mt-4 space-y-2">
            <Label htmlFor="invoiceAddress">Registered Business Address</Label>
            <Textarea
              id="invoiceAddress"
              value={invoiceAddress}
              onChange={(e) => setInvoiceAddress(e.target.value)}
              placeholder={"Door no., street\nArea, Chennai - 600001\nTamil Nadu"}
              rows={4}
              maxLength={500}
            />
            <p className="text-xs text-muted-foreground">
              Printed under &quot;Sold by&quot; on every invoice: use the address on your GST certificate. Left empty,
              invoices use the ship-from address in Labels.
            </p>
          </div>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground">
            Run <code className="font-mono">supabase/migrations/0025_invoices.sql</code> in the Supabase SQL Editor to
            turn on GST invoices.
          </p>
        )}
      </section>

      <FieldError>{error ?? undefined}</FieldError>
      {saved && <p className="text-sm text-success">Settings saved.</p>}

      <Button size="lg" className="w-full" disabled={saving} onClick={handleSave}>
        {saving ? "Saving…" : "Save Settings"}
      </Button>
    </div>
  );
}
