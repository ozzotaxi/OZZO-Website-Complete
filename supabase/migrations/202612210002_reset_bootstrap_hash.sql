-- Re-bootstrap once using the hardened server-peppered derivation deployed with this migration.
delete from public.dashboard_settings where key = 'pin_hash';
delete from public.login_attempts;
