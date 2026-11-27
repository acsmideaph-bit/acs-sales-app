-- Customer stock count: SKU master, units per dealer, pre-fill RPC.
-- Fake people only; everything is rolled back. Run after 00_local_auth_stub.sql,
-- all migrations and the roster seed:
--   psql -v ON_ERROR_STOP=1 -f 08_stock_count_smoke.sql
begin;

insert into org_roster (email, full_name, role, supervisor_email) values
  ('adm8@test.local',  'T8 Admin',   'admin', null),
  ('rsm8@test.local',  'T8 RSM',     'rsm',   null),
  ('kam81@test.local', 'T8 KAM One', 'kam',   'rsm8@test.local'),
  ('kam82@test.local', 'T8 KAM Two', 'kam',   'rsm8@test.local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000008d1', 'adm8@test.local'),
  ('00000000-0000-0000-0000-0000000008a1', 'rsm8@test.local'),
  ('00000000-0000-0000-0000-0000000008b1', 'kam81@test.local'),
  ('00000000-0000-0000-0000-0000000008b2', 'kam82@test.local');

-- Dealer ZZ8A held by KAM One this month; ZZ8B by KAM Two; a sub-dealer of KAM One.
select set_config('app.workflow', 'on', true);
insert into accounts (id, account_type, company_name, bp_code, kam_id) values
  ('18000000-0000-0000-0000-000000000001', 'dealer', 'ZZ8 Dealer A', 'ZZ8A', '00000000-0000-0000-0000-0000000008b1'),
  ('18000000-0000-0000-0000-000000000002', 'dealer', 'ZZ8 Dealer B', 'ZZ8B', '00000000-0000-0000-0000-0000000008b2');
insert into accounts (id, account_type, company_name, kam_id, parent_dealer_id, created_by) values
  ('18000000-0000-0000-0000-000000000003', 'sub_dealer', 'ZZ8 Sub', '00000000-0000-0000-0000-0000000008b1',
   '18000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000008b1');
insert into account_targets (bp_code, month, kam_label, kam_email, kam_id, target_amount) values
  ('ZZ8A', public.manila_month(), 'T8 KAM ONE', 'kam81@test.local', '00000000-0000-0000-0000-0000000008b1', 1000),
  ('ZZ8B', public.manila_month(), 'T8 KAM TWO', 'kam82@test.local', '00000000-0000-0000-0000-0000000008b2', 1000);
select set_config('app.workflow', '', true);

create temp table r8 (n serial, ok boolean, label text);
grant all on r8 to authenticated, anon; grant usage on sequence r8_n_seq to authenticated, anon;
create or replace function pg_temp.err(sql text) returns text language plpgsql as $$
begin execute sql; return null; exception when others then return sqlerrm; end $$;
grant execute on function pg_temp.err(text) to authenticated, anon;

-- ---------------------------------------------------------------- import
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000008b1', true);
select set_config('request.jwt.claim.aal', 'aal2', true);
insert into r8 (ok, label) select pg_temp.err($$select import_sku_lines(public.manila_month(), '[]', '[]')$$) like '%Only an admin%', 'KAM cannot load SKU lines';
insert into r8 (ok, label) select pg_temp.err($$insert into products (sap_code, description, product_line) values ('ZZ8X01', 'x', 'RAC')$$) is not null, 'KAM cannot write products directly';

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000008d1', true);
select set_config('request.jwt.claim.aal', 'aal1', true);
insert into r8 (ok, label) select pg_temp.err($$select import_sku_lines(public.manila_month(), '[]', '[]')$$) like '%Only an admin%', 'Admin without the two-step login cannot load SKU lines';
select set_config('request.jwt.claim.aal', 'aal2', true);

insert into r8 (ok, label) select pg_temp.err($$select import_sku_lines(public.manila_month(),
  '[{"sap_code":"ZZ8S01","description":"MID 1.0HP TEST","product_line":"MBT"}]', '[]')$$) like '%product line%', 'MBT product line refused';
insert into r8 (ok, label) select pg_temp.err($$select import_sku_lines(public.manila_month(),
  '[]', '[{"bp_code":"ZZ8A","sap_code":"ZZ8NOPE","qty":1}]')$$) like '%not in the product list%', 'Units for an unknown SKU refused';

do $$ declare r jsonb; begin
  r := import_sku_lines(public.manila_month(),
    '[{"sap_code":"ZZ8S01","description":"MID 1.0HP TEST HW","model_code":"M-01","product_line":"RAC","category":"HW"},
      {"sap_code":"ZZ8S02","description":"MID 3T TEST FLOOR","product_line":"LC","category":"LC"},
      {"sap_code":"ZZ8S03","description":"MID 1.0HP TEST WINDOW","product_line":"WINDOW","category":"WRAC"}]',
    '[{"bp_code":"ZZ8A","sap_code":"ZZ8S01","qty":5},{"bp_code":"ZZ8A","sap_code":"ZZ8S01","qty":-1},
      {"bp_code":"ZZ8A","sap_code":"ZZ8S02","qty":2},{"bp_code":"ZZ8B","sap_code":"ZZ8S03","qty":9},
      {"bp_code":"ZZ8B","sap_code":"ZZ8S02","qty":0}]');
  insert into r8 (ok, label) values ((r->>'skus')::int = 3 and (r->>'lines')::int = 3, 'Admin loads 3 SKUs, 3 non-zero lines: ' || r::text);
end $$;
insert into r8 (ok, label) select qty = 4, 'Same BP/SKU lines are summed (5 - 1 = 4)' from dealer_sku_sales where bp_code = 'ZZ8A' and sap_code = 'ZZ8S01';

-- Loading the month again replaces it, and a newer description wins.
do $$ declare r jsonb; begin
  r := import_sku_lines(public.manila_month(),
    '[{"sap_code":"ZZ8S01","description":"MID 1.0HP TEST HW RENAMED","product_line":"RAC"}]',
    '[{"bp_code":"ZZ8A","sap_code":"ZZ8S01","qty":7}]');
end $$;
insert into r8 (ok, label) select count(*) = 1 and sum(qty) = 7, 'Reloading a month replaces its units' from dealer_sku_sales where month = public.manila_month() and bp_code like 'ZZ8%';
insert into r8 (ok, label) select description = 'MID 1.0HP TEST HW RENAMED' and model_code = 'M-01', 'Description updated, model code kept' from products where sap_code = 'ZZ8S01';
-- Put B's units back for the visibility checks below.
select import_sku_lines(public.manila_month(),
  '[]', '[{"bp_code":"ZZ8A","sap_code":"ZZ8S01","qty":7},{"bp_code":"ZZ8A","sap_code":"ZZ8S02","qty":2},{"bp_code":"ZZ8B","sap_code":"ZZ8S03","qty":9}]');

-- ---------------------------------------------------------------- reading
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000008b1', true);
insert into r8 (ok, label) select count(*) >= 3, 'KAM reads the product list' from products where sap_code like 'ZZ8%';
insert into r8 (ok, label) select count(*) = 2 and bool_and(bp_code = 'ZZ8A'), 'KAM One sees units of his own dealer only' from dealer_sku_sales where bp_code like 'ZZ8%';
insert into r8 (ok, label) select count(*) = 2 and bool_and(source = 'account') and (array_agg(sap_code order by qty_12m desc))[1] = 'ZZ8S01',
  'Pre-fill: his dealer''s SKUs, most units first' from account_stock_skus('18000000-0000-0000-0000-000000000001');
insert into r8 (ok, label) select count(*) >= 3 and bool_and(source = 'top') and bool_and(qty_12m is null),
  'Pre-fill for a sub-dealer: top sellers, no other dealer''s figures' from account_stock_skus('18000000-0000-0000-0000-000000000003');
insert into r8 (ok, label) select pg_temp.err($$select * from account_stock_skus('18000000-0000-0000-0000-000000000002')$$) like '%not visible%', 'KAM One cannot pre-fill from KAM Two''s dealer';

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000008a1', true);
insert into r8 (ok, label) select count(*) = 3, 'RSM sees units of both his KAMs'' dealers' from dealer_sku_sales where bp_code like 'ZZ8%';
reset role;

set local role anon;
insert into r8 (ok, label) select pg_temp.err('select count(*) from products') is not null, 'anon cannot read products';
insert into r8 (ok, label) select pg_temp.err('select count(*) from dealer_sku_sales') is not null, 'anon cannot read dealer units';
insert into r8 (ok, label) select pg_temp.err($$select * from account_stock_skus('18000000-0000-0000-0000-000000000001')$$) is not null, 'anon cannot call the pre-fill';
reset role;

do $$ declare f text; p int; t int; begin
  select count(*) filter (where ok), count(*) into p, t from r8;
  select string_agg(format('FAIL %s %s', n, label), E'\n' order by n) into f from r8 where not ok;
  raise notice E'%\nTEST 08: % passed, % failed', coalesce(f, ''), p, t - p;
end $$;
rollback;
