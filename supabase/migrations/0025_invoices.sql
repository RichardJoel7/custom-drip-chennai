-- Custom Drip Chennai — GST tax invoices
-- Run in the Supabase SQL Editor AFTER 0024_refunds.sql (staging first, then live).
--
-- Every paid order gets a tax invoice number the moment it's marked paid (online payment
-- confirmed by Cashfree, or a UPI payment confirmed in admin), numbered one after another within
-- each financial year (April–March, India time), as GST requires:
--   CDC/26-27/00001, CDC/26-27/00002, … then CDC/27-28/00001 from 1 April 2027.
-- The invoice PDF itself is drawn by the website (Admin → order → Download Invoice, and the
-- customer's tracking page); only the number and date are stored here.
--
-- orders.invoice_number / invoice_date: set once, never changed.
-- invoice_counters: the last number used in each financial year.
-- settings.invoice_address: the registered business address printed on invoices (Admin → Settings).
--
-- Paid orders from before this migration get their numbers here too, oldest first.

begin;

-- orders ----------------------------------------------------------------------------------------
alter table orders add column if not exists invoice_number text;
alter table orders add column if not exists invoice_date timestamptz;
create unique index if not exists orders_invoice_number_key on orders (invoice_number) where invoice_number is not null;

-- settings --------------------------------------------------------------------------------------
alter table settings add column if not exists invoice_address text;

-- the running number per financial year ---------------------------------------------------------
create table if not exists invoice_counters (
  financial_year text primary key,          -- '26-27'
  last_number integer not null default 0 check (last_number >= 0)
);
-- no policies: only the functions below (security definer) read or write it
alter table invoice_counters enable row level security;

/** The next invoice number for the financial year that `p_at` falls in (India time). */
create or replace function next_invoice_number(p_at timestamptz)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_local timestamp := p_at at time zone 'Asia/Kolkata';
  v_start integer := extract(year from v_local)::integer - case when extract(month from v_local) < 4 then 1 else 0 end;
  v_year text := lpad((v_start % 100)::text, 2, '0') || '-' || lpad(((v_start + 1) % 100)::text, 2, '0');
  v_number integer;
begin
  insert into invoice_counters as c (financial_year, last_number)
  values (v_year, 1)
  on conflict (financial_year) do update set last_number = c.last_number + 1
  returning c.last_number into v_number;
  return 'CDC/' || v_year || '/' || lpad(v_number::text, 5, '0');
end;
$$;

-- An order becomes paid: give it its invoice number (once).
create or replace function orders_assign_invoice()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.payment_status = 'paid' and new.invoice_number is null then
    new.invoice_date := coalesce(new.paid_at, now());
    new.invoice_number := next_invoice_number(new.invoice_date);
  end if;
  return new;
end;
$$;

drop trigger if exists orders_assign_invoice on orders;
create trigger orders_assign_invoice
  before insert or update of payment_status on orders
  for each row execute function orders_assign_invoice();

/** Safety net for the website: numbers a paid order that somehow has none yet. */
create or replace function assign_invoice_number(p_order_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_number text;
begin
  update orders
     set invoice_date = coalesce(paid_at, now()),
         invoice_number = next_invoice_number(coalesce(paid_at, now()))
   where id = p_order_id
     and invoice_number is null
     and payment_status in ('paid', 'refunded');
  select invoice_number into v_number from orders where id = p_order_id;
  return v_number;
end;
$$;

revoke all on function next_invoice_number(timestamptz) from public, anon, authenticated;
revoke all on function assign_invoice_number(uuid) from public, anon, authenticated;
grant execute on function next_invoice_number(timestamptz) to service_role;
grant execute on function assign_invoice_number(uuid) to service_role;

-- orders paid before today: number them oldest first ---------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select id, coalesce(paid_at, created_at) as invoiced_at
      from orders
     where payment_status in ('paid', 'refunded')
       and invoice_number is null
     order by coalesce(paid_at, created_at), created_at, id
  loop
    update orders
       set invoice_date = r.invoiced_at,
           invoice_number = next_invoice_number(r.invoiced_at)
     where id = r.id;
  end loop;
end $$;

commit;

notify pgrst, 'reload schema';
