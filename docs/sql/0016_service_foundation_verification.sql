-- READ ONLY: run after applying migration on isolated test database first.
SELECT c.relname, c.relrowsecurity AS rls_enabled
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname IN ('vehicles','vehicle_booking_links','service_types')
 ORDER BY c.relname;
SELECT code,active,default_price,default_duration_minutes FROM public.service_types ORDER BY code;
SELECT (SELECT count(*) FROM public.vehicles) AS vehicles,
 (SELECT count(*) FROM public.vehicle_booking_links) AS historical_links,
 (SELECT count(*) FROM public.bookings) AS legacy_bookings;
SELECT r.rolname,c.relname,has_table_privilege(r.rolname,c.oid,'SELECT') AS can_read,
 has_table_privilege(r.rolname,c.oid,'INSERT') AS can_insert,
 has_table_privilege(r.rolname,c.oid,'UPDATE') AS can_update,
 has_table_privilege(r.rolname,c.oid,'DELETE') AS can_delete
 FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE r.rolname IN ('anon','authenticated','gas_app_runtime') AND n.nspname='public'
 AND c.relname IN ('vehicles','vehicle_booking_links','service_types')
 ORDER BY r.rolname,c.relname;
