-- Custom Drip Chennai — "Packed" order status
-- Run in the Supabase SQL Editor AFTER 0025_invoices.sql (staging first, then live).
--
-- A paid order can now be marked Packed (parcel ready, waiting for the courier) between Payment
-- Confirmed and Shipped. Customers see it as a step on their tracking page; no email is sent.
-- Nothing else changes: Shipped, Delivered and Cancelled work as before.

begin;

-- drop the old list of statuses (Postgres named it orders_order_status_check; looked up to be sure)
do $$
declare
  old_check record;
begin
  for old_check in
    select conname from pg_constraint
     where conrelid = 'public.orders'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%order_status%'
  loop
    execute format('alter table public.orders drop constraint %I', old_check.conname);
  end loop;
end $$;

alter table orders add constraint orders_order_status_check
  check (order_status in ('new', 'payment_confirmed', 'packed', 'shipped', 'delivered', 'cancelled'));

commit;

notify pgrst, 'reload schema';
