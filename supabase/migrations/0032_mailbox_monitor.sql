-- 0032_mailbox_monitor.sql
--
-- Mailbox monitor for Reports (owner request 2026-12-16): one row per
-- mailbox showing whether it is active and healthy, how much of today's
-- limit it has used split into new (step 1) / follow-up / warmup sends,
-- how it has used its limit over the last 7 complete Pakistan days, and
-- how much due follow-up work is pinned to it. Counting happens in the
-- database so the numbers are never clipped by PostgREST's row cap.
--
-- "Today" is the Pakistan calendar day, matching `sent_today_date` and
-- the daily-limit counter (0027) — the older mailbox_volume function
-- still buckets on UTC; this one does not repeat that.
--
-- Also: mailbox_reserve_send learns the late-day warmup release. The
-- outreach split reserves the warmup goal's slots all day; if warmup
-- under-delivers (outage, pool shortage), those reserved slots used to
-- die unused and the mailbox ended the day below its limit through no
-- fault of outreach. From 21:00 PKT the reserve is released: outreach
-- may use the remaining shared slots (the total cap still binds), so
-- the daily limit can complete. Warmup may still send after 21:00
-- whenever the total cap and the shared gap allow it.

create or replace function public.mailbox_monitor(p_workspace uuid)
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

-- Late-day warmup release in the outreach split guard (see header).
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
  pkt_hour integer := extract(hour from (now() at time zone 'Asia/Karachi'))::integer;
begin
  update public.mailboxes m
     set sent_today = case when m.sent_today_date < today then 1 else m.sent_today + 1 end,
         sent_today_date = today,
         last_send_at = now(),
         last_warmup_at = now()
   where m.id = mailbox
     and m.is_active
     and (allow_paused or m.health_status <> 'paused')
     and (m.sent_today_date < today or m.sent_today < m.daily_limit)
     and (
       greatest(
         coalesce(m.last_send_at, 'epoch'::timestamptz),
         coalesce(m.last_warmup_at, 'epoch'::timestamptz)
       ) <= now() - make_interval(secs => greatest(coalesce(m.min_gap_seconds, 0), 3600))
     )
     -- The outreach split, with the 21:00 PKT release: before 21:00 the
     -- warmup goal's slots are reserved; from 21:00 the reserve is 0 so
     -- unused warmup slots convert to outreach and the day's limit can
     -- complete. The shared total cap above still binds either way.
     and (
       select count(*)
         from public.messages msg
        where msg.mailbox_id = m.id
          and msg.direction = 'outbound'
          and msg.status = 'sent'
          and (msg.sent_at at time zone 'Asia/Karachi')::date = today
          and not coalesce(msg.is_warmup, false)
          and coalesce(msg.meta ->> 'kind', '') <> 'warmup'
     ) < (
       m.daily_limit - case
         when pkt_hour >= 21 then 0
         else coalesce((
           select ws.target_daily_volume
             from public.warmup_settings ws
            where ws.mailbox_id = m.id
              and ws.enabled
         ), 0)
       end
     );

  get diagnostics updated = row_count;
  return updated > 0;
end;
$$;

grant execute on function public.mailbox_reserve_send(uuid, boolean) to authenticated, service_role;
