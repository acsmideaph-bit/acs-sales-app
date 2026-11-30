-- Linked BP codes: a secondary or old SAP BP code whose sales count under a
-- dealer's main BP code.
--
-- Decided with Ronald (Dec 1, 2026): one customer can carry two BP codes in
-- SAP (for example an old code kept after the customer re-registered under a
-- new company). The TTA plan names only the main code, so DSR lines booked to
-- the other code were credited to nobody. A link folds them into the dealer:
-- * already-loaded months are merged once, when the link is made;
-- * every later DSR upload maps the linked code to the main code before it
--   writes, so a re-upload of a month keeps the two consolidated.
-- The DSR's duplicate check still runs on the codes as written in the file.
-- Which codes are linked is company data: the links themselves are made in
-- the SQL editor or with link_bp(), not committed here.

create table public.bp_links (
  old_bp_code     text primary key check (old_bp_code ~ '^[0-9A-Za-z-]{3,20}$'),
  master_bp_code  text not null references public.accounts(bp_code) on update cascade on delete restrict,
  old_name        text,               -- the name SAP shows for the linked code
  note            text,
  created_by      uuid references public.user_profiles(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now(),
  constraint bp_links_not_self check (old_bp_code <> master_bp_code)
);
create index on public.bp_links (master_bp_code);

alter table public.bp_links enable row level security;
create policy bp_links_read on public.bp_links for select to authenticated
  using (public.can_view_bp(master_bp_code));
revoke all on public.bp_links from anon;
revoke insert, update, delete, truncate on public.bp_links from authenticated;

-- Merge what is already loaded under the linked code into the main code.
-- Internal: no admin check, callable only by the owner (SQL editor) and link_bp.
create or replace function public.fold_linked_bp(p_old text, p_master text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_sales int; n_sku int;
begin
  insert into sales_actuals as s (bp_code, month, actual_sales, line_count, import_id)
  select p_master, month, actual_sales, line_count, import_id from sales_actuals where bp_code = p_old
  on conflict (bp_code, month) do update
    set actual_sales = s.actual_sales + excluded.actual_sales,
        line_count   = s.line_count + excluded.line_count;
  get diagnostics n_sales = row_count;
  delete from sales_actuals where bp_code = p_old;

  insert into dealer_sku_sales as d (bp_code, month, sap_code, qty)
  select p_master, month, sap_code, qty from dealer_sku_sales where bp_code = p_old
  on conflict (bp_code, month, sap_code) do update set qty = d.qty + excluded.qty;
  get diagnostics n_sku = row_count;
  delete from dealer_sku_sales where bp_code = p_old;

  return jsonb_build_object('sales_months', n_sales, 'sku_lines', n_sku);
end $$;

-- Admin: link a BP code to a dealer and merge its loaded sales.
create or replace function public.link_bp(p_old text, p_master text, p_old_name text default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o text := btrim(p_old); m text := btrim(p_master); cur text;
begin
  if not public.is_admin() then raise exception 'Only an admin can link BP codes'; end if;
  if not exists (select 1 from accounts where bp_code = m and account_type = 'dealer') then
    raise exception 'BP % is not a dealer in the app', m;
  end if;
  if exists (select 1 from accounts where bp_code = o) then
    raise exception 'BP % is an account of its own; it cannot be folded into another dealer', o;
  end if;
  if exists (select 1 from bp_links where old_bp_code = m) or exists (select 1 from bp_links where master_bp_code = o) then
    raise exception 'Links cannot be chained: link each code straight to the main BP code';
  end if;
  select master_bp_code into cur from bp_links where old_bp_code = o;
  if cur is not null and cur <> m then raise exception 'BP % is already linked to %', o, cur; end if;

  insert into bp_links (old_bp_code, master_bp_code, old_name, note) values (o, m, nullif(btrim(p_old_name), ''), p_note)
  on conflict (old_bp_code) do update set old_name = coalesce(excluded.old_name, bp_links.old_name), note = coalesce(excluded.note, bp_links.note);
  return public.fold_linked_bp(o, m) || jsonb_build_object('old_bp_code', o, 'master_bp_code', m);
end $$;

-- DSR import: same as 20261016000001, plus linked codes mapped to the main code.
create or replace function public.import_sales_actuals(
  p_month date, p_rows jsonb, p_file_name text default null, p_dry_run boolean default true,
  p_categories jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare imp uuid; res jsonb; errors jsonb := '[]'::jsonb; mon date := date_trunc('month', p_month)::date; n_linked int;
begin
  if not public.is_admin() then raise exception 'Only an admin can load the DSR'; end if;
  if p_month is null then raise exception 'Choose the sales month'; end if;
  if mon > public.manila_month() then raise exception 'The sales month cannot be in the future'; end if;
  if p_categories is null or jsonb_typeof(p_categories->'included') <> 'array'
     or jsonb_array_length(p_categories->'included') = 0 then
    raise exception 'Say which product groups are ACS sales (RAC, LC, Window); the DSR must have a product-group column';
  end if;
  if exists (select 1 from jsonb_array_elements_text(p_categories->'included') c where upper(c) not in ('RAC','LC','WINDOW')) then
    raise exception 'Only RAC, LC and Window AC sales are credited to ACS';
  end if;

  drop table if exists _dsr_raw; drop table if exists _dsr;
  create temp table _dsr_raw on commit drop as
  select btrim(r->>'bp_code') as bp_code, (r->>'amount')::numeric as amount, coalesce((r->>'lines')::int, 1) as lines
  from jsonb_array_elements(p_rows) r;

  select errors || coalesce(jsonb_agg(jsonb_build_object('type', 'bad_bp_code', 'bp_code', bp_code)), '[]')
    into errors from _dsr_raw where bp_code is null or bp_code !~ '^[0-9A-Za-z-]{3,20}$';
  select errors || coalesce(jsonb_agg(jsonb_build_object('type', 'duplicate_bp_code', 'bp_code', bp_code)), '[]')
    into errors from (select bp_code from _dsr_raw group by bp_code having count(*) > 1) x;

  select count(*) into n_linked from _dsr_raw r join bp_links l on l.old_bp_code = r.bp_code;
  create temp table _dsr on commit drop as
  select coalesce(l.master_bp_code, r.bp_code) as bp_code, sum(r.amount) as amount, sum(r.lines)::int as lines
  from _dsr_raw r left join bp_links l on l.old_bp_code = r.bp_code
  group by 1;

  res := jsonb_build_object(
    'month', mon,
    'bp_codes', (select count(*) from _dsr),
    'linked_bp_codes', n_linked,
    'total', (select coalesce(sum(amount), 0) from _dsr),
    'in_plan', (select count(*) from _dsr d where exists (select 1 from accounts a where a.bp_code = d.bp_code)),
    'in_plan_total', (select coalesce(sum(amount), 0) from _dsr d where exists (select 1 from accounts a where a.bp_code = d.bp_code)),
    'replaces_existing', exists (select 1 from sales_actuals where month = mon),
    'categories', p_categories,
    'errors', errors);

  if p_dry_run or jsonb_array_length(errors) > 0 then return res || jsonb_build_object('applied', false); end if;

  insert into data_imports (kind, sales_month, file_name, row_count, account_count, total_amount, summary)
  values ('sales_dsr', mon, p_file_name, (select coalesce(sum(lines), 0) from _dsr), (select count(*) from _dsr), (res->>'total')::numeric, res)
  returning id into imp;
  delete from sales_actuals where month = mon;
  insert into sales_actuals (bp_code, month, actual_sales, line_count, import_id)
  select bp_code, mon, amount, lines, imp from _dsr;
  return res || jsonb_build_object('applied', true, 'import_id', imp);
end $$;

-- SKU units: same as 20261127000002, plus linked codes mapped to the main code.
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
  select coalesce(l.master_bp_code, x.bp_code) as bp_code, x.sap_code, sum(x.qty) as qty
  from (select btrim(r->>'bp_code') as bp_code, btrim(r->>'sap_code') as sap_code, (r->>'qty')::numeric as qty
        from jsonb_array_elements(p_rows) r) x
  left join bp_links l on l.old_bp_code = x.bp_code
  group by 1, 2;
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

revoke execute on function public.fold_linked_bp(text, text) from public, anon, authenticated;
revoke execute on function public.link_bp(text, text, text, text) from public, anon;
grant execute on function public.link_bp(text, text, text, text) to authenticated;
revoke execute on function public.import_sales_actuals(date, jsonb, text, boolean, jsonb) from public, anon;
grant execute on function public.import_sales_actuals(date, jsonb, text, boolean, jsonb) to authenticated;
revoke execute on function public.import_sku_lines(date, jsonb, jsonb) from public, anon;
grant execute on function public.import_sku_lines(date, jsonb, jsonb) to authenticated;
