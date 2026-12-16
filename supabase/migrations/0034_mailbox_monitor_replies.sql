-- 0034_mailbox_monitor_replies.sql
--
-- Mailbox monitor learns replies (owner request 2026-12-16): each
-- mailbox row now also shows how many replies it received today,
-- yesterday, and across the last 7 complete Pakistan days (with the
-- per-day average and the 7-day reply rate against outreach sent),
-- plus when its most recent reply arrived.
--
-- A "reply" is the same definition Reports already uses (0027): an
-- inbound message that is neither a bounce nor an auto-reply. Warmup
-- mail is excluded twice over — warmup inbound is never stored in
-- `messages` (the warmup engine counts it from the envelope), and the
-- is_warmup / meta.kind guards keep any legacy warmup row out. The
-- receiving mailbox is `messages.mailbox_id`, stamped at insert by
-- the inbound poller, so attribution needs no thread guessing.
--
-- Days are Pakistan days, matching the rest of the monitor. The
-- 7-day reply rate divides replies received in the last 7 complete
-- days by outreach (new + follow-up, warmup excluded) sent in the
-- same window; it is null when the mailbox sent no outreach then.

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
  replies_today bigint,
  replies_yesterday bigint,
  replies_7d bigint,
  replies_avg7_per_day numeric,
  reply_rate_7d_pct numeric,
  last_reply_at timestamptz,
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
    select
      s.mb,
      s.pkt_day,
      count(*) as total_sends,
      count(*) filter (where not s.is_warmup) as outreach_sends
    from sends s, today t
    where s.pkt_day < t.d
    group by s.mb, s.pkt_day
  ),
  week_counts as (
    select
      dc.mb,
      coalesce(sum(dc.total_sends), 0) as week_total,
      coalesce(sum(dc.outreach_sends), 0) as week_outreach,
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
  replies as (
    select
      msg.mailbox_id as mb,
      (msg.received_at at time zone 'Asia/Karachi')::date as pkt_day,
      msg.received_at
    from public.messages msg
    where msg.workspace_id = p_workspace
      and msg.direction = 'inbound'
      and msg.mailbox_id is not null
      and msg.received_at is not null
      and not msg.is_bounce
      and not msg.is_auto_reply
      and not coalesce(msg.is_warmup, false)
      and coalesce(msg.meta ->> 'kind', '') <> 'warmup'
      and msg.deleted_at is null
  ),
  reply_counts as (
    select
      r.mb,
      count(*) filter (where r.pkt_day = t.d) as replies_today,
      count(*) filter (where r.pkt_day = t.d - 1) as replies_yesterday,
      count(*) filter (where r.pkt_day >= t.d - 7 and r.pkt_day < t.d) as replies_7d,
      max(r.received_at) as last_reply_at
    from replies r, today t
    group by r.mb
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
    coalesce(rc.replies_today, 0),
    coalesce(rc.replies_yesterday, 0),
    coalesce(rc.replies_7d, 0),
    round(coalesce(rc.replies_7d, 0)::numeric / 7, 1),
    case
      when coalesce(wc.week_outreach, 0) > 0
        then round(coalesce(rc.replies_7d, 0)::numeric * 100 / wc.week_outreach, 1)
      else null
    end,
    rc.last_reply_at,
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
  left join reply_counts rc on rc.mb = m.id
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
