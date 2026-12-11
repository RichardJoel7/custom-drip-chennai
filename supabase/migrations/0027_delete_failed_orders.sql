-- Custom Drip Chennai — admins can delete failed orders
-- Run in the Supabase SQL Editor AFTER 0026_packed_status.sql (staging first, then live).
--
-- Test orders and abandoned payments clutter the order list and the numbers. An admin can now
-- permanently delete an order, but only one that was cancelled AND whose payment failed or was
-- rejected: no money was taken, so there's no sale, invoice or refund to keep a record of. Its
-- items and any queued emails go with it (they're linked "on delete cascade").
-- Paid, refunded or still-pending orders can never be deleted, whatever the website asks.

begin;

drop policy if exists orders_admin_delete on orders;
create policy orders_admin_delete on orders
  for delete using (
    is_admin()
    and order_status = 'cancelled'
    and payment_status in ('failed', 'rejected')
  );

commit;

notify pgrst, 'reload schema';
