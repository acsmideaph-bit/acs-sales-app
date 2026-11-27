-- "Show Sales Data" tick box on the FCR (Nov 27, 2026).
--
-- Why: some people who confirm the minutes are not authorized to see the
-- account's sales. The minutes now leave sales figures out unless the KAM
-- ticks the box (form_data.show_sales_data = true, default off). Hiding them
-- in the page is not enough: the public link would still download them, so
-- get_fcr_ack_details() strips the same keys here. Keep the key list in step
-- with SALES_SECTION_KEYS in src/lib/fcrTemplates.js.

-- 1. Existing FCRs already sent to the customer showed sales in their minutes.
--    Mark them so the archive (PDF minutes) still matches what was confirmed.
--    Workflow mode skips guard_fcr (which would otherwise reset the
--    acknowledgement on a form_data change); the touch trigger is paused so
--    updated_at, which guards stale saves and sorts reports, does not move.
select set_config('app.workflow', 'on', true);
alter table public.fcrs disable trigger t_fcrs_touch;
update public.fcrs
   set form_data = coalesce(form_data, '{}'::jsonb) || '{"show_sales_data": true}'::jsonb
 where ack_status <> 'not_sent'
   and not coalesce(form_data ? 'show_sales_data', false);
alter table public.fcrs enable trigger t_fcrs_touch;

-- 2. Public acknowledgement page: sales sections only when the box is ticked.
create or replace function public.fcr_minutes_form_data(p_form jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select case
    when p_form is null then null
    when coalesce(p_form->>'show_sales_data', 'false') = 'true' then p_form
    else p_form - array['account_performance', 'tta_trip', 'product_targets', 'sell_through']
  end
$$;
revoke execute on function public.fcr_minutes_form_data(jsonb) from public, anon;
grant execute on function public.fcr_minutes_form_data(jsonb) to authenticated, service_role;

create or replace function public.get_fcr_ack_details(p_token uuid)
returns table (
  visit_date date, period text, template_id text, template_version int,
  customer_info jsonb, form_data jsonb,
  attendee_name text, attendee_designation text,
  ack_status text, acknowledged_name text, acknowledged_comment text, acknowledged_at timestamptz,
  submitter_name text, submitter_position text
)
language sql stable security definer set search_path = public as $$
  select f.visit_date, f.period, f.template_id, f.template_version,
         case when live then f.customer_info end,
         case when live then public.fcr_minutes_form_data(f.form_data) end,
         case when live then f.attendee_name end,
         case when live then f.attendee_designation end,
         case when live then f.ack_status else 'expired' end,
         case when live then f.acknowledged_name end,
         case when live then f.acknowledged_comment end,
         f.acknowledged_at,
         p.full_name, p.position
  from fcrs f
  join user_profiles p on p.id = f.owner_id
  cross join lateral (select public.ack_link_live(f.ack_status, f.acknowledged_at) as live) l
  where p_token is not null and f.ack_token = p_token
$$;
revoke execute on function public.get_fcr_ack_details(uuid) from public;
grant execute on function public.get_fcr_ack_details(uuid) to anon, authenticated;
