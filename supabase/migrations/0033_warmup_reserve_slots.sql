-- 0033_warmup_reserve_slots.sql
--
-- Supersedes the 21:00 release in 0032. Warmup sends interleaved with
-- outreach through the day (owner, 2026-12-16) — never bunched at the
-- end — so the outreach split no longer releases on a clock time. It
-- reserves exactly the slots warmup still needs AND can still reach:
-- gap-spaced send moments left before Pakistan midnight, counted from
-- the shared send clock. Slots warmup cannot reach convert to
-- outreach so the daily limit completes; while enough slots remain,
-- warmup's full remaining goal stays reserved and warmup keeps
-- claiming its share of the day as slots come. Mirrors
-- warmupReserveSlots in src/warmup/plan.ts slot for slot.
--
-- Also adds last_warmup_at to mailbox_monitor so Reports can show
-- warmup activity per mailbox, not just the shared last-send clock.

create or replace function public.mailbox_reserve_send(
  mailbox uuid,
  allow_paused boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  updated integer;
  today date := (now() at time zone 'Asia/Karachi')::date;
  day_end timestamptz := ((today + 1)::timestamp at time zone 'Asia/Karachi');
  m record;
  warmup_target integer := 0;
  warmup_sent integer := 0;
  outreach_sent integer := 0;
  gap_seconds integer;
  next_slot timestamptz;
  slots_remaining integer := 0;
  reserve_slots integer := 0;
begin
  select * into m from public.mailboxes where id = mailbox;
  if not found then
    return false;
  end if;

  select coalesce(ws.target_daily_volume, 0) into warmup_target
    from public.warmup_settings ws
   where ws.mailbox_id = mailbox and ws.enabled;
  warmup_target := coalesce(warmup_target, 0);

  select
    count(*) filter (where coalesce(msg.is_warmup, false) or coalesce(msg.meta ->> 'kind', '') = 'warmup'),
    count(*) filter (where not coalesce(msg.is_warmup, false) and coalesce(msg.meta ->> 'kind', '') <> 'warmup')
    into warmup_sent, outreach_sent
    from public.messages msg
   where msg.mailbox_id = mailbox
     and msg.direction = 'outbound'
     and msg.status = 'sent'
     and (msg.sent_at at time zone 'Asia/Karachi')::date = today;

  -- Gap-spaced slots left today from the shared clock (minimum gap,
  -- floored at 1 hour like the reserve floor below).
  gap_seconds := greatest(coalesce(m.min_gap_seconds, 0), 3600);
  next_slot := greatest(
    now(),
    greatest(
      coalesce(m.last_send_at, 'epoch'::timestamptz),
      coalesce(m.last_warmup_at, 'epoch'::timestamptz)
    ) + make_interval(secs => gap_seconds)
  );
  if next_slot < day_end then
    slots_remaining := 1 + floor(
      extract(epoch from (day_end - interval '1 second' - next_slot)) / gap_seconds
    )::integer;
  end if;

  reserve_slots := least(
    greatest(warmup_target - warmup_sent, 0),
    slots_remaining
  );

  update public.mailboxes mb
     set sent_today = case when mb.sent_today_date < today then 1 else mb.sent_today + 1 end,
         sent_today_date = today,
         last_send_at = now(),
         last_warmup_at = now()
   where mb.id = mailbox
     and mb.is_active
     and (allow_paused or mb.health_status <> 'paused')
     and (mb.sent_today_date < today or mb.sent_today < mb.daily_limit)
     and (
       greatest(
         coalesce(mb.last_send_at, 'epoch'::timestamptz),
         coalesce(mb.last_warmup_at, 'epoch'::timestamptz)
       ) <= now() - make_interval(secs => greatest(coalesce(mb.min_gap_seconds, 0), 3600))
     )
     -- Outreach cap: total minus warmup already sent minus the slots
     -- warmup still needs and can still reach today.
     and outreach_sent < (mb.daily_limit - warmup_sent - reserve_slots);

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

grant execute on function public.mailbox_reserve_send(uuid, boolean) to authenticated, service_role;

-- mailbox_monitor with last_warmup_at (function signature changes, so
-- drop and recreate).
drop function if exists public.mailbox_monitor(uuid);

create function public.mailbox_monitor(p_workspace uuid)
returns table (
  mailbox_id uuid,
  email text,
  is_active boolean,
  health_status text,
  daily_limit integer,
  warmup_enabled boolean,
  warmup_target integer,
  today_new bigint,
  today_followup bigint,
  today_warmup bigint,
  today_total bigint,
  yesterday_total bigint,
  avg7_per_day numeric,
  days_at_limit_7d bigint,
  backlog_due bigint,
  backlog_oldest_due timestamptz,
  active_campaigns bigint,
  reputation_score integer,
  bounce_rate numeric,
  last_send_at timestamptz,
  last_warmup_at timestamptz,
  last_error text
)
language sql
security definer
set search_path = public
as $$
  with today as (
    select (now() at time zone 'Asia/Karachi')::date as d
  ),
  sends as (
    select
      msg.mailbox_id as mb,
      (msg.sent_at at time zone 'Asia/Karachi')::date as pkt_day,
      (coalesce(msg.is_warmup, false) or coalesce(msg.meta ->> 'kind', '') = 'warmup') as is_warmup,
      msg.step_number
    from public.messages msg, today t
    where msg.workspace_id = p_workspace
      and msg.direction = 'outbound'
      and msg.status = 'sent'
      and msg.mailbox_id is not null
      and msg.sent_at is not null
      and (msg.sent_at at time zone 'Asia/Karachi')::date >= t.d - 7
  ),
  today_counts as (
    select
      s.mb,
      count(*) filter (where not s.is_warmup and s.step_number = 1) as new_sends,
      count(*) filter (where not s.is_warmup and coalesce(s.step_number, 0) >= 2) as followup_sends,
      count(*) filter (where s.is_warmup) as warmup_sends,
      count(*) as total_sends
    from sends s, today t
    where s.pkt_day = t.d
    group by s.mb
  ),
  day_counts as (
    select s.mb, s.pkt_day, count(*) as total_sends
    from sends s, today t
    where s.pkt_day < t.d
    group by s.mb, s.pkt_day
  ),
  week_counts as (
    select
      dc.mb,
      coalesce(sum(dc.total_sends), 0) as week_total,
      count(*) filter (where dc.total_sends >= m.daily_limit) as days_at_limit
    from day_counts dc
    join public.mailboxes m on m.id = dc.mb
    group by dc.mb
  ),
  yesterday_counts as (
    select dc.mb, dc.total_sends
    from day_counts dc, today t
    where dc.pkt_day = t.d - 1
  ),
  backlog as (
    select
      cc.mailbox_id as mb,
      count(*) as due_count,
      min(cc.next_send_at) as oldest_due
    from public.campaign_contacts cc
    join public.campaigns c on c.id = cc.campaign_id
    where cc.workspace_id = p_workspace
      and c.status = 'active'
      and cc.status in ('pending', 'active')
      and cc.current_step >= 1
      and cc.next_send_at is not null
      and cc.next_send_at <= now()
      and cc.mailbox_id is not null
    group by cc.mailbox_id
  ),
  campaign_pools as (
    select
      m.id as mb,
      count(c.id) as campaigns
    from public.mailboxes m
    left join public.campaigns c
      on c.workspace_id = m.workspace_id
     and c.status = 'active'
     and (
       c.mailbox_ids is null
       or c.mailbox_ids = '[]'::jsonb
       or c.mailbox_ids @> jsonb_build_array(m.id::text)
     )
    where m.workspace_id = p_workspace
    group by m.id
  ),
  latest_health as (
    select distinct on (h.mailbox_id)
      h.mailbox_id as mb,
      h.reputation_score,
      h.bounce_rate
    from public.mailbox_health h
    where h.workspace_id = p_workspace
    order by h.mailbox_id, h.date desc
  )
  select
    m.id,
    m.email,
    m.is_active,
    m.health_status,
    m.daily_limit,
    coalesce(ws.enabled, false),
    coalesce(ws.target_daily_volume, 0),
    coalesce(tc.new_sends, 0),
    coalesce(tc.followup_sends, 0),
    coalesce(tc.warmup_sends, 0),
    coalesce(tc.total_sends, 0),
    coalesce(yc.total_sends, 0),
    round(coalesce(wc.week_total, 0)::numeric / 7, 1),
    coalesce(wc.days_at_limit, 0),
    coalesce(b.due_count, 0),
    b.oldest_due,
    coalesce(cp.campaigns, 0),
    lh.reputation_score,
    lh.bounce_rate,
    greatest(m.last_send_at, m.last_warmup_at),
    m.last_warmup_at,
    m.last_error
  from public.mailboxes m
  left join public.warmup_settings ws on ws.mailbox_id = m.id
  left join today_counts tc on tc.mb = m.id
  left join yesterday_counts yc on yc.mb = m.id
  left join week_counts wc on wc.mb = m.id
  left join backlog b on b.mb = m.id
  left join campaign_pools cp on cp.mb = m.id
  left join latest_health lh on lh.mb = m.id
  where m.workspace_id = p_workspace
    and public.is_workspace_member(p_workspace)
  order by m.email;
$$;

grant execute on function public.mailbox_monitor(uuid) to authenticated, service_role;
