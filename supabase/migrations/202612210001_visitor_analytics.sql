create extension if not exists pgcrypto;

create table if not exists public.analytics_events (
  id bigint generated always as identity primary key,
  occurred_at timestamptz not null default now(),
  visitor_id uuid not null,
  session_id uuid not null,
  event_name text not null check (event_name in (
    'page_view','heartbeat','book_click','app_download_click','apple_download_click',
    'android_download_click','call_click','quote_request','quote_completed',
    'email_click','drive_with_us_click'
  )),
  page_path text not null,
  referrer_source text not null default 'Direct',
  device_type text not null check (device_type in ('mobile','desktop','tablet')),
  metadata jsonb not null default '{}'::jsonb,
  constraint analytics_metadata_size check (octet_length(metadata::text) <= 2048),
  constraint analytics_page_path_size check (length(page_path) <= 240)
);

create index if not exists analytics_events_occurred_idx on public.analytics_events (occurred_at desc);
create index if not exists analytics_events_visitor_idx on public.analytics_events (visitor_id, occurred_at desc);
create index if not exists analytics_events_session_idx on public.analytics_events (session_id, occurred_at desc);
create index if not exists analytics_events_name_idx on public.analytics_events (event_name, occurred_at desc);

create table if not exists public.dashboard_settings (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.dashboard_sessions (
  token_hash text primary key,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  user_agent_hash text not null
);

create table if not exists public.login_attempts (
  client_hash text primary key,
  failed_count integer not null default 0,
  window_started_at timestamptz not null default now(),
  locked_until timestamptz
);

revoke all on public.analytics_events, public.dashboard_settings, public.dashboard_sessions, public.login_attempts from public, anon, authenticated;

create or replace function public.purge_analytics_data()
returns void language plpgsql security definer set search_path = '' as $$
begin
  delete from public.analytics_events where occurred_at < now() - interval '13 months';
  delete from public.dashboard_sessions where expires_at < now() or last_seen_at < now() - interval '20 minutes';
  delete from public.login_attempts where window_started_at < now() - interval '24 hours';
end;
$$;

comment on table public.analytics_events is
  'Consent-gated, pseudonymous OZZO usage analytics. No names, contact details, addresses, booking details or raw IP addresses.';

create or replace function public.dashboard_analytics_report(range_start timestamptz, range_end timestamptz)
returns jsonb language sql stable security definer set search_path = '' as $$
  with filtered as (
    select * from public.analytics_events
    where occurred_at >= range_start and occurred_at < range_end
  ),
  active as (
    select count(distinct visitor_id)::int as value from public.analytics_events
    where occurred_at >= now() - interval '5 minutes'
      and event_name in ('page_view','heartbeat')
  ),
  totals as (
    select jsonb_build_object(
      'active', (select value from active),
      'unique_visitors', count(distinct visitor_id),
      'total_visits', count(distinct session_id),
      'page_views', count(*) filter (where event_name = 'page_view'),
      'book_clicks', count(*) filter (where event_name = 'book_click'),
      'app_download_clicks', count(*) filter (where event_name = 'app_download_click'),
      'apple_download_clicks', count(*) filter (where event_name = 'apple_download_click'),
      'android_download_clicks', count(*) filter (where event_name = 'android_download_click'),
      'call_clicks', count(*) filter (where event_name = 'call_click'),
      'quote_requests', count(*) filter (where event_name = 'quote_request'),
      'quote_completed', count(*) filter (where event_name = 'quote_completed'),
      'email_clicks', count(*) filter (where event_name = 'email_click'),
      'drive_with_us', count(*) filter (where event_name = 'drive_with_us_click')
    ) value from filtered
  ),
  pages as (
    select coalesce(jsonb_agg(jsonb_build_object('label', page_path, 'value', value) order by value desc), '[]'::jsonb) value
    from (select page_path, count(*)::int value from filtered where event_name='page_view' group by page_path limit 50) q
  ),
  sources as (
    select coalesce(jsonb_agg(jsonb_build_object('label', referrer_source, 'value', value) order by value desc), '[]'::jsonb) value
    from (select referrer_source, count(distinct session_id)::int value from filtered group by referrer_source) q
  ),
  devices as (
    select coalesce(jsonb_agg(jsonb_build_object('label', device_type, 'value', value) order by value desc), '[]'::jsonb) value
    from (select device_type, count(distinct visitor_id)::int value from filtered group by device_type) q
  ),
  graph as (
    select coalesce(jsonb_agg(jsonb_build_object('timestamp', bucket, 'visitors', visitors, 'views', views) order by bucket), '[]'::jsonb) value
    from (
      select date_trunc(case when range_end-range_start <= interval '2 days' then 'hour' else 'day' end, occurred_at) bucket,
             count(distinct visitor_id)::int visitors,
             count(*) filter (where event_name='page_view')::int views
      from filtered group by 1
    ) q
  )
  select jsonb_build_object(
    'totals', totals.value, 'pages', pages.value, 'sources', sources.value,
    'devices', devices.value, 'graph', graph.value, 'generated_at', now()
  ) from totals, pages, sources, devices, graph;
$$;

revoke all on function public.dashboard_analytics_report(timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.dashboard_analytics_report(timestamptz,timestamptz) to service_role;
