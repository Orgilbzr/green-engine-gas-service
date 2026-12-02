-- Phase 1: additive foundation only. Run manually after backup and staging validation.
-- No changes to existing bookings, payment logic, capacity or RLS policies.
BEGIN;
CREATE TABLE public.vehicles (
  id serial PRIMARY KEY,
  plate text NOT NULL,
  model text NOT NULL,
  manufacture_year smallint,
  vin text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicles_plate_check CHECK (plate = upper(regexp_replace(btrim(plate), '[[:space:]]+', '', 'g')) AND length(plate) BETWEEN 2 AND 20),
  CONSTRAINT vehicles_model_check CHECK (length(btrim(model)) BETWEEN 1 AND 120),
  CONSTRAINT vehicles_year_check CHECK (manufacture_year IS NULL OR manufacture_year BETWEEN 1900 AND 2100),
  CONSTRAINT vehicles_vin_check CHECK (vin IS NULL OR vin ~ '^[A-HJ-NPR-Z0-9]{17}$')
);
CREATE UNIQUE INDEX vehicles_plate_unique ON public.vehicles(plate);
CREATE UNIQUE INDEX vehicles_vin_unique ON public.vehicles(vin) WHERE vin IS NOT NULL;
CREATE TABLE public.vehicle_booking_links (
  booking_id integer PRIMARY KEY REFERENCES public.bookings(id) ON DELETE CASCADE,
  vehicle_id integer NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  linked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vehicle_booking_links_vehicle_idx ON public.vehicle_booking_links(vehicle_id);
CREATE TABLE public.service_types (
  code text PRIMARY KEY,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  default_duration_minutes integer,
  default_price integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_types_code_check CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  CONSTRAINT service_types_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT service_types_duration_check CHECK (default_duration_minutes IS NULL OR default_duration_minutes > 0),
  CONSTRAINT service_types_price_check CHECK (default_price IS NULL OR default_price >= 0)
);
INSERT INTO public.service_types(code,name) VALUES
  ('lpg','LPG суурилуулалт'),
  ('oil_change','Тос, масло солих'),
  ('egr_cleaning','EGR цэвэрлэгээ');
-- Inactive catalog entries do not disable legacy LPG booking; no existing route reads this table.
ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_booking_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.service_types ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vehicles, public.vehicle_booking_links, public.service_types FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.vehicles_id_seq FROM PUBLIC, anon, authenticated;
-- No runtime mutation permissions until authenticated, audited service endpoints are implemented.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'gas_app_runtime') THEN
    REVOKE ALL ON public.vehicles, public.vehicle_booking_links, public.service_types FROM gas_app_runtime;
    REVOKE ALL ON SEQUENCE public.vehicles_id_seq FROM gas_app_runtime;
    GRANT SELECT ON public.vehicles, public.vehicle_booking_links, public.service_types TO gas_app_runtime;
    CREATE POLICY vehicles_runtime_select ON public.vehicles FOR SELECT TO gas_app_runtime USING (true);
    CREATE POLICY vehicle_booking_links_runtime_select ON public.vehicle_booking_links FOR SELECT TO gas_app_runtime USING (true);
    CREATE POLICY service_types_runtime_select ON public.service_types FOR SELECT TO gas_app_runtime USING (true);
  END IF;
END $$;
COMMIT;
