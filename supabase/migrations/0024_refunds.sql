-- Custom Drip Chennai — Refunds
-- Run in the Supabase SQL Editor AFTER 0023_cash_on_delivery.sql (staging first, then live).
--
-- A cancelled order that was paid can now be marked Refunded (Admin → the order's page) once the
-- money has gone back to the customer. The dashboard's revenue counts:
--   paid and not cancelled          → the whole total
--   cancelled, prepaid              → nothing (the money is owed back: refund it, then mark it Refunded)
--   cancelled, Cash on Delivery     → only what was paid online (COD charge + advance): it's non-refundable
--   refunded                        → nothing
--
-- orders.payment_status gains 'refunded'; orders.refunded_at is when it was marked refunded.

begin;

alter table orders drop constraint if exists orders_payment_status_check;
alter table orders add constraint orders_payment_status_check
  check (payment_status in ('pending_verification', 'awaiting_payment', 'paid', 'rejected', 'failed', 'refunded'));

alter table orders add column if not exists refunded_at timestamptz;

commit;

notify pgrst, 'reload schema';
