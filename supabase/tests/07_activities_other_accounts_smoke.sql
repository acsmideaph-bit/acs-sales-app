-- MCP activities + Other (no TTA) accounts: RLS and workflow smoke test.
-- Fake people only; everything is rolled back. Run after 00_local_auth_stub.sql
-- and all migrations:  psql -v ON_ERROR_STOP=1 -f 07_activities_other_accounts_smoke.sql
begin;

insert into org_roster (email, full_name, role, supervisor_email) values
  ('ch7@test.local',   'T7 Channel Head', 'channel_head', null),
  ('rsm71@test.local', 'T7 RSM One',      'rsm', 'ch7@test.local'),
  ('rsm72@test.local', 'T7 RSM Two',      'rsm', 'ch7@test.local'),
  ('kam71@test.local', 'T7 KAM One',      'kam', 'rsm71@test.local'),
  ('kam72@test.local', 'T7 KAM Two',      'kam', 'rsm72@test.local');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000007c1', 'ch7@test.local'),
  ('00000000-0000-0000-0000-0000000007a1', 'rsm71@test.local'),
  ('00000000-0000-0000-0000-0000000007a2', 'rsm72@test.local'),
  ('00000000-0000-0000-0000-0000000007b1', 'kam71@test.local'),
  ('00000000-0000-0000-0000-0000000007b2', 'kam72@test.local');

-- One TTA dealer held by KAM Two this month.
select set_config('app.workflow', 'on', true);
insert into accounts (id, account_type, company_name, bp_code, kam_id) values
  ('17000000-0000-0000-0000-000000000001', 'dealer', 'ZZ7 Plan Dealer', 'ZZ7PLAN', '00000000-0000-0000-0000-0000000007b2');
insert into account_targets (bp_code, month, kam_label, kam_email, kam_id, target_amount)
  values ('ZZ7PLAN', public.manila_month(), 'T7 KAM TWO', 'kam72@test.local', '00000000-0000-0000-0000-0000000007b2', 1000);
select set_config('app.workflow', '', true);

create temp table r7 (n serial, ok boolean, label text);
grant all on r7 to authenticated; grant usage on sequence r7_n_seq to authenticated;

-- ---------------------------------------------------------------- Other accounts
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007b1', true);

do $$ declare a accounts; begin
  a := add_other_account('  ZZ7   Incremental  Trading ', 'ZZ7OTH1', false, 'south luzon', 'CALABARZON', 'Ana', '0917', 'Lipa', null);
  insert into r7 (ok, label) values (a.account_type = 'other' and a.kam_id = '00000000-0000-0000-0000-0000000007b1'
    and a.company_name = 'ZZ7 Incremental Trading' and a.area = 'SOUTH LUZON' and a.dealer_classification = 'OTHER (NO TTA)', 'KAM adds an Other account (name tidied, area upper-cased)');
end $$;

do $$ begin
  perform add_other_account('Someone Else', 'ZZ7PLAN', false, 'NCR', null);
  insert into r7 (ok, label) values (false, 'BP already in the TTA plan is refused');
exception when others then
  insert into r7 (ok, label) values (sqlerrm like '%in the TTA plan%T7 KAM Two%', 'BP already in the TTA plan is refused, naming the KAM: ' || sqlerrm);
end $$;

do $$ begin
  perform add_other_account('Another Name', 'ZZ7OTH1', false, 'NCR', null);
  insert into r7 (ok, label) values (false, 'BP already added as Other is refused');
exception when others then
  insert into r7 (ok, label) values (sqlerrm like '%already added%ZZ7 Incremental Trading%', 'BP already added as Other is refused: ' || sqlerrm);
end $$;

do $$ begin
  perform add_other_account('zz7 plan dealer', null, true, 'NCR', null);
  insert into r7 (ok, label) values (false, 'Name of an existing dealer is refused');
exception when others then
  insert into r7 (ok, label) values (sqlerrm like '%already exists%', 'Name of an existing dealer is refused');
end $$;

do $$ begin
  perform add_other_account('ZZ7 No Code Yet', null, false, 'NCR', null);
  insert into r7 (ok, label) values (false, 'Blank BP without "No BP yet" is refused');
exception when others then
  insert into r7 (ok, label) values (sqlerrm like '%No BP yet%', 'Blank BP without "No BP yet" is refused');
end $$;

do $$ declare a accounts; begin
  a := add_other_account('ZZ7 No Code Yet', null, true, 'NCR', null);
  insert into r7 (ok, label) values (a.bp_code is null and a.account_type = 'other', 'Blank BP with "No BP yet" is accepted');
end $$;

select set_config('app.workflow', '', true);  -- RPCs above leave it on for this test transaction
do $$ begin
  insert into accounts (account_type, company_name, kam_id) values ('other', 'ZZ7 Sneaky', '00000000-0000-0000-0000-0000000007b1');
  insert into r7 (ok, label) values (false, 'A plain insert of an Other account is refused');
exception when others then
  insert into r7 (ok, label) values (true, 'A plain insert of an Other account is refused');
end $$;

select set_config('app.workflow', '', true);  -- RPCs above leave it on for this test transaction
-- The KAM cannot take over another owner or change the type.
update accounts set kam_id = '00000000-0000-0000-0000-0000000007b2', account_type = 'dealer', contact_no = '0918'
 where company_name = 'ZZ7 Incremental Trading';
insert into r7 (ok, label) select kam_id = '00000000-0000-0000-0000-0000000007b1' and account_type = 'other' and contact_no = '0918',
  'KAM edits contacts but not owner or type' from accounts where company_name = 'ZZ7 Incremental Trading';

select set_config('app.workflow', '', true);  -- RPCs above leave it on for this test transaction
-- FCR on own Other account is allowed.
do $$ begin
  insert into fcrs (owner_id, account_id, visit_date, period, template_id, template_version)
  select '00000000-0000-0000-0000-0000000007b1', id, current_date - 1, 'AM', 'acs_dealer', 3 from accounts where bp_code = 'ZZ7OTH1';
  insert into r7 (ok, label) values (true, 'KAM files an FCR on their Other account');
exception when others then
  insert into r7 (ok, label) values (false, 'KAM files an FCR on their Other account: ' || sqlerrm);
end $$;

select set_config('app.workflow', '', true);  -- RPCs above leave it on for this test transaction
-- Visibility as KAM Two, RSM Two, RSM One.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007b2', true);
insert into r7 (ok, label) select count(*) = 0, 'Another KAM cannot see the Other account' from accounts where bp_code = 'ZZ7OTH1';
do $$ begin
  insert into fcrs (owner_id, account_id, visit_date, period, template_id, template_version)
  values ('00000000-0000-0000-0000-0000000007b2', (select id from accounts where company_name = 'ZZ7 Incremental Trading'), current_date - 1, 'AM', 'acs_dealer', 3);
  insert into r7 (ok, label) values (false, 'Another KAM cannot file on it');
exception when others then
  insert into r7 (ok, label) values (true, 'Another KAM cannot file on it');
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007a2', true);
insert into r7 (ok, label) select count(*) = 0, 'Another RSM cannot see it' from accounts where bp_code = 'ZZ7OTH1';
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007a1', true);
insert into r7 (ok, label) select count(*) = 1, 'The KAM''s RSM sees it' from accounts where bp_code = 'ZZ7OTH1';
reset role;

-- Incremental sales: DSR row for the Other BP.
insert into sales_actuals (bp_code, month, actual_sales) values ('ZZ7OTH1', public.manila_month(), 55000);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007b1', true);
insert into r7 (ok, label) select count(*) = 1, 'KAM sees the incremental sales of their Other BP' from sales_actuals where bp_code = 'ZZ7OTH1';
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007b2', true);
insert into r7 (ok, label) select count(*) = 0, 'Another KAM does not' from sales_actuals where bp_code = 'ZZ7OTH1';
reset role;

-- The owner sync keeps the Other account's KAM; a plan row promotes it to dealer.
select set_config('request.jwt.claim.sub', '', true);  -- as the daily job (no signed-in user)
select sync_account_owners();
insert into r7 (ok, label) select kam_id = '00000000-0000-0000-0000-0000000007b1', 'Owner sync keeps the Other account''s KAM'
  from accounts where bp_code = 'ZZ7OTH1';
insert into account_targets (bp_code, month, kam_label, kam_email, kam_id, target_amount)
  values ('ZZ7OTH1', public.manila_month(), 'T7 KAM ONE', 'kam71@test.local', '00000000-0000-0000-0000-0000000007b1', 500);
insert into r7 (ok, label) select account_type = 'dealer' and dealer_classification is null, 'A TTA plan row turns the Other account into a dealer'
  from accounts where bp_code = 'ZZ7OTH1';

-- ---------------------------------------------------------------- MCP activities
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007b1', true);
insert into itineraries (id, owner_id, month, visits, activities)
values ('27000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000007b1', public.manila_month(), '[]',
        jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'activity', 'Admin Day', 'visit_date', public.manila_month(), 'period', 'DAY')));
do $$ begin
  perform submit_itinerary('27000000-0000-0000-0000-000000000001');
  insert into r7 (ok, label) values (true, 'A plan with only activities can be submitted');
exception when others then
  insert into r7 (ok, label) values (false, 'A plan with only activities can be submitted: ' || sqlerrm);
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007a1', true);
select review_itinerary('27000000-0000-0000-0000-000000000001', true, null);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007b1', true);

do $$ declare e jsonb; begin
  e := add_leave_to_plan('27000000-0000-0000-0000-000000000001', public.manila_month() + 2, 'DAY', 'Family matter');
  insert into r7 (ok, label) values ((e->>'added_after_approval')::boolean and e->>'activity' = 'Personal Leave', 'KAM adds leave to an approved plan');
end $$;
insert into r7 (ok, label) select status = 'approved' and jsonb_array_length(activities) = 2, 'Plan stays approved, leave is on it'
  from itineraries where id = '27000000-0000-0000-0000-000000000001';

do $$ begin
  perform add_leave_to_plan('27000000-0000-0000-0000-000000000001', public.manila_month() + 2, 'AM', null);
  insert into r7 (ok, label) values (false, 'Same-day leave twice is refused');
exception when others then insert into r7 (ok, label) values (sqlerrm like '%already on the plan%', 'Same-day leave twice is refused');
end $$;
do $$ begin
  perform add_leave_to_plan('27000000-0000-0000-0000-000000000001', (public.manila_month() + interval '1 month')::date, 'AM', null);
  insert into r7 (ok, label) values (false, 'Leave outside the plan month is refused');
exception when others then insert into r7 (ok, label) values (sqlerrm like '%within%', 'Leave outside the plan month is refused');
end $$;

select set_config('app.workflow', '', true);  -- RPCs above leave it on for this test transaction
-- Other activities cannot be slipped into an approved plan by a plain update.
update itineraries set activities = activities || '[{"activity":"Incentive Trip"}]'::jsonb where id = '27000000-0000-0000-0000-000000000001';
insert into r7 (ok, label) select jsonb_array_length(activities) = 2, 'A plain update cannot change an approved plan'
  from itineraries where id = '27000000-0000-0000-0000-000000000001';

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000007b2', true);
do $$ begin
  perform add_leave_to_plan('27000000-0000-0000-0000-000000000001', public.manila_month() + 3, 'AM', null);
  insert into r7 (ok, label) values (false, 'Another KAM cannot add leave to this plan');
exception when others then insert into r7 (ok, label) values (sqlerrm like '%Not your MCP Plan%', 'Another KAM cannot add leave to this plan');
end $$;
reset role;

do $$ declare f text; p int; t int; begin
  select count(*) filter (where ok), count(*) into p, t from r7;
  select string_agg(format('FAIL %s %s', n, label), E'\n' order by n) into f from r7 where not ok;
  raise notice E'%\nTEST 07: % passed, % failed', coalesce(f, ''), p, t - p;
end $$;
rollback;
