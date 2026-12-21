-- Browser roles remain blocked. Only the trusted Edge Function service role may
-- read or write the private analytics and dashboard security tables.
grant select, insert, update, delete on table
  public.analytics_events,
  public.dashboard_settings,
  public.dashboard_sessions,
  public.login_attempts
to service_role;

grant usage, select on sequence public.analytics_events_id_seq to service_role;
