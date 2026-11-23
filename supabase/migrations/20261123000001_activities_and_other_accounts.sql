-- KAM and RSM orientation suggestions (Christine Joy Villanueva, Nov 23, 2026),
-- approved by Ronald the same day:
--
-- 1. Non-visit days on the MCP Plan: Admin Day, Incentive Trip, Pro Shop
--    Opening, Personal Leave, Others. They live in their own column
--    (itineraries.activities), NOT in visits, so every visit count already in
--    the app (plan vs actual, dashboards, digests) stays a pure field-work
--    measure (decision D). An activity needs no FCR.
--    Personal Leave may be added to an approved plan without re-approval; it
--    is marked "added after approval" for the RSM (decision A). Anything else
--    still goes through Revise and re-approval.
--
-- 2. "Other" accounts: a customer BP that is not in the TTA plan but may bring
--    incremental sales. A KAM adds one through add_other_account() (never a
--    plain insert). The BP code is required unless the KAM ticks "No BP yet"
--    (decision B); a BP already in the plan, or already added as an Other
--    account, is refused with a message naming where it is. Owned and seen
--    like a dealer (decision C): the KAM who added it, their superiors,
--    leadership and admins. No target, so its DSR sales are incremental.
--    If the BP later appears in a TTA plan upload, the account becomes a
--    normal dealer automatically and keeps its FCR history.
--
-- 3. "Others" purpose on MCP visits: client only (purpose stays free text).

-- ---------------------------------------------------------------------------
-- 1. Activities on the MCP Plan
-- ---------------------------------------------------------------------------
-- Entry shape: {id, activity, other, visit_date, period ('AM'|'PM'|'DAY'),
--               account_id (optional, e.g. Pro Shop Opening), notes,
--               added_after_approval, added_at}

alter table public.itineraries add column if not exists activities jsonb not null default '[]'::jsonb;

-- A month on leave is still a plan: at least one visit OR one activity.
create or replace function public.submit_itinerary(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare it itineraries%rowtype; sup uuid;
begin
  select * into it from itineraries where id = p_id for update;
  if not found or it.owner_id <> auth.uid() then raise exception 'Not your MCP Plan'; end if;
  if not public.is_writer() then raise exception 'Your account is read-only'; end if;
  if it.status not in ('draft','rejected') then raise exception 'This plan is already %', it.status; end if;
  if jsonb_array_length(it.visits) + jsonb_array_length(coalesce(it.activities, '[]'::jsonb)) = 0 then
    raise exception 'Add at least one visit or activity before submitting';
  end if;
  select supervisor_id into sup from user_profiles where id = auth.uid();
  if sup is null then raise exception 'No direct superior is set on your profile. Ask the admin to update the org chart.'; end if;
  perform set_config('app.workflow', 'on', true);
  update itineraries set status = 'pending_approval', submitted_at = now(),
    reviewed_by = null, reviewed_at = null, review_comment = null
  where id = p_id;
end $$;

-- Personal Leave on an approved (or pending) plan, without sending it back.
create or replace function public.add_leave_to_plan(p_id uuid, p_date date, p_period text, p_notes text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare it itineraries%rowtype; entry jsonb;
begin
  select * into it from itineraries where id = p_id for update;
  if not found or it.owner_id <> auth.uid() then raise exception 'Not your MCP Plan'; end if;
  if not public.is_writer() then raise exception 'Your account is read-only'; end if;
  if it.status not in ('approved','pending_approval') then
    raise exception 'This plan is still a draft. Add the leave in the plan itself.';
  end if;
  if p_date is null or date_trunc('month', p_date)::date <> it.month then
    raise exception 'The leave date must be within %', to_char(it.month, 'FMMonth YYYY');
  end if;
  if coalesce(p_period, '') not in ('AM','PM','DAY') then raise exception 'Choose AM, PM or whole day'; end if;
  if exists (select 1 from jsonb_array_elements(coalesce(it.activities, '[]'::jsonb)) e
             where e->>'activity' = 'Personal Leave' and e->>'visit_date' = p_date::text
               and (e->>'period' = 'DAY' or p_period = 'DAY' or e->>'period' = p_period)) then
    raise exception 'Personal Leave is already on the plan for that day';
  end if;
  entry := jsonb_build_object('id', gen_random_uuid(), 'activity', 'Personal Leave', 'other', '',
    'visit_date', p_date, 'period', p_period, 'account_id', null,
    'notes', left(coalesce(trim(p_notes), ''), 500), 'added_after_approval', true, 'added_at', now());
  perform set_config('app.workflow', 'on', true);
  update itineraries set activities = coalesce(activities, '[]'::jsonb) || entry where id = p_id;
  return entry;
end $$;

revoke execute on function public.add_leave_to_plan(uuid, date, text, text) from public, anon;
grant execute on function public.add_leave_to_plan(uuid, date, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Other accounts (not in the TTA plan)
-- ---------------------------------------------------------------------------

alter table public.accounts drop constraint if exists accounts_account_type_check;
alter table public.accounts add constraint accounts_account_type_check
  check (account_type in ('dealer','sub_dealer','other'));
alter table public.accounts drop constraint if exists accounts_bp_code_dealer_only;
alter table public.accounts add constraint accounts_bp_code_dealer_only
  check (bp_code is null or account_type in ('dealer','other'));

create or replace function public.add_other_account(
  p_company_name text, p_bp_code text, p_no_bp boolean, p_area text, p_region text,
  p_contact_person text default null, p_contact_no text default null, p_business_address text default null,
  p_owners text default null)
returns public.accounts language plpgsql security definer set search_path = public as $$
declare nm text := regexp_replace(btrim(coalesce(p_company_name, '')), '\s+', ' ', 'g');
        bp text := nullif(btrim(coalesce(p_bp_code, '')), '');
        hit accounts%rowtype; holder text; rec accounts%rowtype;
begin
  if not public.is_filer() then raise exception 'Only KAMs can add accounts'; end if;
  if nm = '' then raise exception 'Enter the company name'; end if;
  if bp is null and not coalesce(p_no_bp, false) then
    raise exception 'Enter the BP code, or tick "No BP yet" if the customer has none';
  end if;
  if bp is not null and bp !~ '^[0-9A-Za-z-]{3,20}$' then
    raise exception 'BP code % does not look right (letters, digits or dashes only)', bp;
  end if;
  if coalesce(btrim(p_area), '') = '' then raise exception 'Choose the area'; end if;

  if bp is not null then
    select * into hit from accounts where bp_code = bp;
    if found then
      if hit.account_type = 'dealer' then
        select coalesce(p.full_name, t.kam_label) into holder
        from account_targets t left join user_profiles p on p.id = t.kam_id
        where t.bp_code = bp order by abs(t.month - public.manila_month()) limit 1;
        raise exception 'BP % is in the TTA plan as % (KAM: %). Ask your RSM if it should be yours.',
          bp, hit.company_name, coalesce(holder, 'unassigned');
      end if;
      select full_name into holder from user_profiles where id = hit.kam_id;
      raise exception 'BP % was already added as "%" (KAM: %). Pick it from your list, or ask your RSM.',
        bp, hit.company_name, coalesce(holder, 'unassigned');
    end if;
  end if;
  select * into hit from accounts where lower(btrim(company_name)) = lower(nm) and account_type in ('dealer','other') limit 1;
  if found then
    select full_name into holder from user_profiles where id = hit.kam_id;
    raise exception '"%" already exists%. Pick it from the list, or ask your RSM.',
      hit.company_name, case when hit.bp_code is not null then ' as BP ' || hit.bp_code else '' end
      || case when holder is not null then ' (KAM: ' || holder || ')' else '' end;
  end if;

  perform set_config('app.workflow', 'on', true);
  insert into accounts (account_type, company_name, bp_code, area, region, contact_person, contact_no,
                        business_address, owners, dealer_classification, kam_id, created_by)
  values ('other', nm, bp, upper(btrim(p_area)), nullif(btrim(coalesce(p_region, '')), ''),
          nullif(btrim(coalesce(p_contact_person, '')), ''), nullif(btrim(coalesce(p_contact_no, '')), ''),
          nullif(btrim(coalesce(p_business_address, '')), ''), nullif(btrim(coalesce(p_owners, '')), ''),
          'OTHER (NO TTA)', auth.uid(), auth.uid())
  returning * into rec;
  return rec;
end $$;

revoke execute on function public.add_other_account(text, text, boolean, text, text, text, text, text, text) from public, anon;
grant execute on function public.add_other_account(text, text, boolean, text, text, text, text, text, text) to authenticated;

-- Client writes: sub-dealers may be inserted (as before); Other accounts only
-- through add_other_account. On update an Other account keeps its type and
-- owner; the BP code can be filled in later by an admin when it was "No BP yet".
create or replace function public.guard_account() returns trigger
language plpgsql set search_path = public as $$
declare parent_kam uuid;
begin
  if public.in_workflow() then return new; end if;

  if tg_op = 'INSERT' then
    if new.account_type <> 'sub_dealer' then
      raise exception 'Dealer accounts come only from the TTA plan upload (by BP code). Add sub-dealers here, or use "Other account (not in TTA)".';
    end if;
    new.bp_code := null; new.registered_name := null; new.mdm_name := null; new.area := null;
    select t.kam_id into parent_kam
    from accounts d join account_targets t on t.bp_code = d.bp_code and t.month = public.manila_month()
    where d.id = new.parent_dealer_id;
    if parent_kam is not null then new.kam_id := parent_kam;
    elsif public.my_role() = 'kam' then new.kam_id := auth.uid();
    end if;
    return new;
  end if;

  new.registered_name := old.registered_name;
  new.mdm_name := old.mdm_name;
  if old.account_type = 'other' then
    new.account_type := 'other';
    new.kam_id := old.kam_id;
    new.area := coalesce(nullif(upper(btrim(coalesce(new.area, ''))), ''), old.area);
    if old.bp_code is not null or not public.is_admin() then new.bp_code := old.bp_code; end if;
    if new.bp_code is distinct from old.bp_code and exists (select 1 from accounts where bp_code = new.bp_code) then
      raise exception 'BP % is already used by another account', new.bp_code;
    end if;
    return new;
  end if;

  new.bp_code := old.bp_code;
  new.area := old.area;
  if old.account_type = 'dealer' then
    if not (old.bp_code is null and public.is_admin()) then
      new.account_type := old.account_type;
      new.company_name := old.company_name;
    end if;
    if old.bp_code is not null then new.kam_id := old.kam_id; end if;
  elsif new.account_type <> 'sub_dealer' then
    raise exception 'A sub-dealer cannot be turned into a dealer. Dealers come from the TTA plan upload.';
  end if;
  return new;
end $$;

-- FCR ownership: Other accounts behave like sub-dealers (their KAM files).
create or replace function public.check_fcr_account_owner() returns trigger
language plpgsql security definer set search_path = public as $$
declare a accounts%rowtype;
begin
  if public.in_workflow() then return new; end if;
  if tg_op = 'UPDATE' and new.account_id = old.account_id
     and public.manila_month(new.visit_date) = public.manila_month(old.visit_date) then
    return new;
  end if;
  select * into a from accounts where id = new.account_id;
  if not found then raise exception 'Account not found'; end if;
  if a.account_type = 'dealer' then
    if a.bp_code is null then
      raise exception '% has no BP code yet. Ask the admin to link it to the TTA plan.', a.company_name;
    end if;
    if not exists (select 1 from account_targets t
                   where t.bp_code = a.bp_code and t.month = public.manila_month(new.visit_date)
                     and t.kam_id = new.owner_id) then
      raise exception '% (BP %) is not assigned to you for %.', a.company_name, a.bp_code, to_char(new.visit_date, 'FMMonth YYYY');
    end if;
  elsif a.kam_id is distinct from new.owner_id then
    raise exception '% % is assigned to another KAM.',
      case when a.account_type = 'other' then 'Account' else 'Sub-dealer' end, a.company_name;
  end if;
  return new;
end $$;

-- The owner sync must not clear the KAM of an Other account that has a BP
-- code but no plan row (that is what makes it "other").
create or replace function public.sync_account_owners() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer := 0; m integer; cur date := public.manila_month();
begin
  if auth.uid() is not null and not public.is_admin() then
    raise exception 'Only an admin can run the owner sync';
  end if;
  perform set_config('app.workflow', 'on', true);

  update account_targets t set kam_id = p.id
  from user_profiles p
  where t.kam_email is not null and lower(p.email) = lower(t.kam_email) and t.kam_id is distinct from p.id;
  update account_targets set kam_id = null
  where kam_id is not null and (kam_email is null
        or not exists (select 1 from user_profiles p where p.id = account_targets.kam_id and lower(p.email) = lower(account_targets.kam_email)));

  update accounts a set kam_id = t.kam_id
  from account_targets t
  where t.bp_code = a.bp_code and t.month = cur and a.kam_id is distinct from t.kam_id;
  get diagnostics m = row_count; n := n + m;

  -- A dealer in the plan with no row this month has no owner this month.
  update accounts a set kam_id = null
  where a.account_type = 'dealer' and a.bp_code is not null and a.kam_id is not null
    and not exists (select 1 from account_targets t where t.bp_code = a.bp_code and t.month = cur);
  get diagnostics m = row_count; n := n + m;

  update accounts s set kam_id = d.kam_id
  from accounts d
  where s.account_type = 'sub_dealer' and s.parent_dealer_id = d.id
    and d.bp_code is not null and d.kam_id is not null and s.kam_id is distinct from d.kam_id;
  get diagnostics m = row_count; n := n + m;
  return n;
end $$;

-- An Other account whose BP shows up in a TTA plan upload becomes a dealer.
create or replace function public.promote_other_on_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.workflow', 'on', true);
  update accounts set account_type = 'dealer',
         dealer_classification = nullif(dealer_classification, 'OTHER (NO TTA)')
  where bp_code = new.bp_code and account_type = 'other';
  return new;
end $$;
drop trigger if exists t_targets_promote_other on public.account_targets;
create trigger t_targets_promote_other after insert on public.account_targets
  for each row execute function public.promote_other_on_plan();
revoke execute on function public.promote_other_on_plan() from public, anon;

-- Incremental sales: an Other account's DSR sales are visible to whoever may
-- see the account (its KAM and their superiors), on top of the dealer rules.
create or replace function public.can_view_bp(p_bp text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_global_reader()
      or public.my_role() in ('channel_head','director')
      or exists (select 1 from account_targets t
                 where t.bp_code = p_bp and t.kam_id is not null
                   and t.month in (public.manila_month(), (public.manila_month() - interval '1 month')::date)
                   and (t.kam_id = auth.uid() or public.is_above(t.kam_id)))
      or exists (select 1 from accounts a join fcrs f on f.account_id = a.id
                 where a.bp_code = p_bp and (f.owner_id = auth.uid() or public.is_above(f.owner_id)))
      or exists (select 1 from accounts a
                 where a.bp_code = p_bp and a.account_type = 'other' and a.kam_id is not null
                   and (a.kam_id = auth.uid() or public.is_above(a.kam_id)))
$$;

select 'activities column' as item, count(*)::text as ok from information_schema.columns
 where table_schema = 'public' and table_name = 'itineraries' and column_name = 'activities'
union all
select 'functions', count(*)::text from pg_proc where proname in ('add_other_account', 'add_leave_to_plan', 'promote_other_on_plan');
