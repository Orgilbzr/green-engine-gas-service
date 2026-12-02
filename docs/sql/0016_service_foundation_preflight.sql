-- READ ONLY: review aggregate identity candidates; never assume a plate is a permanent identity.
WITH candidates AS (
 SELECT upper(regexp_replace(btrim(plate),'[[:space:]]+','','g')) AS normalized_plate,
 count(*) AS bookings, count(DISTINCT lower(btrim(vehicle))) AS models,
 count(DISTINCT manufacture_year) AS years
 FROM public.bookings GROUP BY 1
)
SELECT count(*) AS plate_groups,
 count(*) FILTER (WHERE bookings > 1) AS repeated_plate_groups,
 count(*) FILTER (WHERE models > 1 OR years > 1) AS conflicting_identity_groups,
 count(*) FILTER (WHERE length(normalized_plate) NOT BETWEEN 2 AND 20) AS invalid_plate_groups
FROM candidates;
SELECT to_regclass('public.vehicles') AS vehicles,
 to_regclass('public.vehicle_booking_links') AS vehicle_booking_links,
 to_regclass('public.service_types') AS service_types;
