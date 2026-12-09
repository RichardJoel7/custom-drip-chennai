-- Custom Drip Chennai — Cash on Delivery (COD) for shop tees
-- Run in the Supabase SQL Editor AFTER 0022_email_queue.sql (staging first, then live).
--
-- A COD order costs the prepaid price plus a COD charge (Settings → Cash on Delivery). Part of it
-- is paid online when the order is placed (the COD charge plus an advance), through Cashfree as
-- usual; the rest is collected in cash by the courier (Shiprocket). With the defaults, a ₹599 tee:
--   total ₹699 = ₹599 + ₹100 COD charge
--   paid online now ₹300 = ₹100 COD charge + ₹200 advance
--   collected on delivery ₹399
--
-- The online part works exactly like a prepaid order (payment_method 'cashfree', the same payment
-- window, the same cancel-if-unpaid), so the order counts once that part is paid, and its full
-- total counts as revenue. Custom Studio tees can't be bought with COD.
--
-- orders.payment_type: 'prepaid' (everything paid online) or 'cod'
-- orders.cod_fee:      the COD charge included in the total
-- orders.cod_amount:   what the courier collects on delivery (0 for prepaid)
-- So what's paid online is always total - cod_amount.

begin;

do $$
begin
  if not exists (select 1 from pg_proc where proname = 'place_order_with_coupon') then
    raise exception 'Run 0019_coupons.sql to 0022_email_queue.sql before 0023_cash_on_delivery.sql.';
  end if;
end $$;

-- orders ----------------------------------------------------------------------------------------
alter table orders add column if not exists payment_type text not null default 'prepaid';
alter table orders add column if not exists cod_fee numeric(10,2) not null default 0;
alter table orders add column if not exists cod_amount numeric(10,2) not null default 0;

alter table orders drop constraint if exists orders_payment_type_check;
alter table orders add constraint orders_payment_type_check check (payment_type in ('prepaid', 'cod'));
alter table orders drop constraint if exists orders_cod_amounts_check;
alter table orders add constraint orders_cod_amounts_check check (cod_fee >= 0 and cod_amount >= 0 and cod_amount <= total);

create index if not exists orders_payment_type_idx on orders (payment_type) where payment_type = 'cod';

-- settings: the COD terms, editable in the admin -------------------------------------------------
alter table settings add column if not exists cod_enabled boolean not null default true;
alter table settings add column if not exists cod_fee numeric(10,2) not null default 100;
alter table settings add column if not exists cod_advance numeric(10,2) not null default 200;

alter table settings drop constraint if exists settings_cod_terms_check;
alter table settings add constraint settings_cod_terms_check
  check (cod_fee >= 0 and cod_advance >= 0 and cod_fee + cod_advance >= 1);

-- place_cod_order(): a shop-only order, paid partly online and partly on delivery ----------------
-- Same arguments as place_order_with_coupon() minus the payment method (always the online advance)
-- and the custom items (COD is for shop tees only). Returns what to charge online now as well.
create or replace function place_cod_order(
  p_full_name text,
  p_mobile_number text,
  p_email text,
  p_instagram_username text,
  p_address_line1 text,
  p_address_line2 text,
  p_area text,
  p_city text,
  p_state text,
  p_pincode text,
  p_order_notes text,
  p_upi_transaction_id text,
  p_items jsonb,
  p_auth_user_id uuid default null,
  p_custom_items jsonb default '[]'::jsonb,
  p_coupon_code text default null
)
returns table (
  out_order_id uuid,
  out_order_number text,
  out_tracking_token text,
  out_total numeric,
  out_pay_now numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings record;
  v_order record;
  v_fee numeric(10,2);
  v_pay_now numeric(10,2);
  v_total numeric(10,2);
begin
  select cod_enabled, cod_fee, cod_advance into v_settings from settings where id = 1;
  if not coalesce(v_settings.cod_enabled, false) then
    raise exception 'COD_UNAVAILABLE';
  end if;
  if jsonb_array_length(coalesce(p_custom_items, '[]'::jsonb)) > 0 then
    raise exception 'COD_NOT_FOR_CUSTOM';
  end if;

  select * into v_order from place_order_with_coupon(
    p_full_name, p_mobile_number, p_email, p_instagram_username, p_address_line1, p_address_line2,
    p_area, p_city, p_state, p_pincode, p_order_notes, null, p_items, p_auth_user_id,
    '[]'::jsonb, 'cashfree', p_coupon_code
  );

  v_fee := greatest(coalesce(v_settings.cod_fee, 0), 0);
  v_total := v_order.out_total + v_fee;
  v_pay_now := greatest(v_fee + greatest(coalesce(v_settings.cod_advance, 0), 0), 1);
  if v_pay_now >= v_total then
    -- nothing would be left to collect on delivery: it's simply a prepaid order
    raise exception 'COD_NOT_NEEDED';
  end if;

  update orders
    set payment_type = 'cod',
        cod_fee = v_fee,
        total = v_total,
        cod_amount = v_total - v_pay_now,
        updated_at = now()
    where id = v_order.out_order_id;

  return query select v_order.out_order_id, v_order.out_order_number, v_order.out_tracking_token, v_total, v_pay_now;
end;
$$;

revoke all on function place_cod_order(text, text, text, text, text, text, text, text, text, text, text, text, jsonb, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function place_cod_order(text, text, text, text, text, text, text, text, text, text, text, text, jsonb, uuid, jsonb, text) to service_role;

commit;

notify pgrst, 'reload schema';
