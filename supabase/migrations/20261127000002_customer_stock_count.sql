-- Customer stock count on the FCR (Ronald, Nov 27, 2026).
--
-- The KAM may record the customer's stock per SKU on a separate page of the
-- FCR: units on hand and display/demo units, in separate columns. Optional.
-- When entered, it is part of the minutes the customer confirms.
--
-- The count itself lives in fcrs.form_data.stock_count (template dealer v4,
-- sub-dealer v3), NOT in its own table, so it gets the existing protection
-- for free: the ack-reset trigger (edit after the request = confirm again),
-- the guard_fcr workflow lock, the updated_at save guard, and buildMinutes()
-- as the single source for preview, public page and PDF. fcr_minutes_form_data()
-- strips only the sales keys, so the count reaches the acknowledgement page.
--
-- This migration adds what the count page needs to pick SKUs:
--   products          SKU master (SAP code, description, product line), filled
--                     from the DSR / SAP gross-sales file on every sales load.
--   dealer_sku_sales  units sold to each BP code per SKU per month (same file),
--                     to pre-fill a dealer's usual SKUs and, later, to estimate
--                     sell-out between two counts.
--   import_sku_lines()   admin, called by the Targets page after a sales month loads.
--   account_stock_skus() the SKUs a visible account bought in the last 12
--                     months (or the top sellers when it has no BP code / none).

create table public.products (
  sap_code      text primary key check (sap_code ~ '^[0-9A-Za-z./-]{3,30}$'),
  description   text not null,
  model_code    text,
  product_line  text not null check (product_line in ('RAC','LC','WINDOW')),
  category      text,                 -- the file's own group value (HW, LC, WRAC...)
  active        boolean not null default true,
  first_month   date,
  last_month    date,
  updated_at    timestamptz not null default now()
);
create index products_line_idx on public.products (product_line) where active;

create table public.dealer_sku_sales (
  bp_code    text not null,
  month      date not null check (extract(day from month) = 1),
  sap_code   text not null references public.products(sap_code) on update cascade,
  qty        numeric(12,2) not null,
  primary key (bp_code, month, sap_code)
);
create index dealer_sku_sales_month_idx on public.dealer_sku_sales (month);

alter table public.products enable row level security;
alter table public.dealer_sku_sales enable row level security;

-- The SKU list is not confidential: every signed-in user with a role may read it.
create policy products_read on public.products for select to authenticated
  using (public.my_role() is not null);
-- Units sold per dealer follow the same rule as the dealer's sales figures.
create policy dealer_sku_sales_read on public.dealer_sku_sales for select to authenticated
  using (public.can_view_bp(bp_code));
-- No insert/update/delete policies: writes go only through import_sku_lines().
revoke all on public.products, public.dealer_sku_sales from anon;
revoke insert, update, delete, truncate on public.products, public.dealer_sku_sales from authenticated;

-- p_products: [{sap_code, description, model_code, product_line, category}]
-- p_rows:     [{bp_code, sap_code, qty}]  (ACS groups only, already summed per BP/SKU)
-- Replaces the month's units, like import_sales_actuals replaces its sales.
create or replace function public.import_sku_lines(p_month date, p_products jsonb, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare mon date := date_trunc('month', p_month)::date; n_prod int; n_rows int;
begin
  if not public.is_admin() then raise exception 'Only an admin can load the DSR'; end if;
  if p_month is null then raise exception 'Choose the sales month'; end if;
  if mon > public.manila_month() then raise exception 'The sales month cannot be in the future'; end if;
  if jsonb_typeof(p_products) <> 'array' or jsonb_typeof(p_rows) <> 'array' then raise exception 'Bad SKU payload'; end if;

  drop table if exists _prod; drop table if exists _units;
  create temp table _prod on commit drop as
  select distinct on (sap_code) * from (
    select btrim(p->>'sap_code') as sap_code,
           left(nullif(btrim(p->>'description'), ''), 200) as description,
           left(nullif(btrim(p->>'model_code'), ''), 60) as model_code,
           upper(btrim(p->>'product_line')) as product_line,
           left(nullif(btrim(p->>'category'), ''), 60) as category
    from jsonb_array_elements(p_products) p) x
  order by sap_code;
  if exists (select 1 from _prod where sap_code is null or sap_code !~ '^[0-9A-Za-z./-]{3,30}$'
                                    or description is null or product_line not in ('RAC','LC','WINDOW')) then
    raise exception 'Some SKUs have no SAP code, no description, or a product line other than RAC, LC or Window';
  end if;

  create temp table _units on commit drop as
  select btrim(r->>'bp_code') as bp_code, btrim(r->>'sap_code') as sap_code, sum((r->>'qty')::numeric) as qty
  from jsonb_array_elements(p_rows) r group by 1, 2;
  if exists (select 1 from _units where bp_code is null or bp_code !~ '^[0-9A-Za-z-]{3,20}$') then
    raise exception 'Some SKU lines have no valid BP code';
  end if;
  if exists (select 1 from _units u where not exists (select 1 from _prod p where p.sap_code = u.sap_code)
                                      and not exists (select 1 from products p where p.sap_code = u.sap_code)) then
    raise exception 'Some SKU lines name a SAP code that is not in the product list';
  end if;

  insert into products as t (sap_code, description, model_code, product_line, category, first_month, last_month)
  select sap_code, description, model_code, product_line, category, mon, mon from _prod
  on conflict (sap_code) do update set
    -- the newest file names the SKU; keep the first month it was seen
    description  = case when excluded.last_month >= coalesce(t.last_month, excluded.last_month) then excluded.description else t.description end,
    model_code   = coalesce(excluded.model_code, t.model_code),
    product_line = excluded.product_line,
    category     = coalesce(excluded.category, t.category),
    first_month  = least(t.first_month, excluded.first_month),
    last_month   = greatest(t.last_month, excluded.last_month),
    updated_at   = now();
  get diagnostics n_prod = row_count;

  delete from dealer_sku_sales where month = mon;
  insert into dealer_sku_sales (bp_code, month, sap_code, qty)
  select bp_code, mon, sap_code, qty from _units where qty <> 0;
  get diagnostics n_rows = row_count;
  return jsonb_build_object('month', mon, 'skus', n_prod, 'lines', n_rows);
end $$;

-- SKUs to pre-fill an account's stock count: what it bought from CMIP in the
-- last 12 months (most units first). An account with no BP code or no
-- purchases (sub-dealers, new accounts) gets the 15 top-selling SKUs instead.
-- Gate: the caller must be able to see the account (same rule as accounts_read).
create or replace function public.account_stock_skus(p_account uuid)
returns table (sap_code text, description text, model_code text, product_line text, qty_12m numeric, last_month date, source text)
language plpgsql stable security definer set search_path = public as $$
declare a accounts%rowtype; since date := (public.manila_month() - interval '12 months')::date;
begin
  select * into a from accounts where id = p_account;
  if not found or public.my_role() is null
     -- can_view_account() returns NULL (not false) when nothing matches: RLS reads
     -- that as "no", a plain NOT would let it through.
     or not coalesce(public.can_view_account(a.id, a.kam_id, a.bp_code, case when a.account_type = 'sub_dealer' then a.created_by end), false) then
    raise exception 'Account not found or not visible to you';
  end if;
  if a.bp_code is not null then
    return query
      select p.sap_code, p.description, p.model_code, p.product_line, sum(s.qty), max(s.month), 'account'::text
      from dealer_sku_sales s join products p on p.sap_code = s.sap_code
      where s.bp_code = a.bp_code and s.month >= since and p.active
      group by p.sap_code having sum(s.qty) > 0
      order by sum(s.qty) desc
      limit 40;
    if found then return; end if;
  end if;
  return query
    select p.sap_code, p.description, p.model_code, p.product_line, null::numeric, null::date, 'top'::text
    from dealer_sku_sales s join products p on p.sap_code = s.sap_code
    where s.month >= since and p.active
    group by p.sap_code having sum(s.qty) > 0
    order by sum(s.qty) desc
    limit 15;
end $$;

revoke execute on function public.import_sku_lines(date, jsonb, jsonb) from public, anon;
revoke execute on function public.account_stock_skus(uuid) from public, anon;
grant execute on function public.import_sku_lines(date, jsonb, jsonb) to authenticated;
grant execute on function public.account_stock_skus(uuid) to authenticated;
