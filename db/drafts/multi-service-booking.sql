-- Draft only: not a registered Drizzle migration. Do not execute in production.
-- Must be tested on isolated PostgreSQL and coordinated with application release.
begin;

-- Marker is read through to_jsonb(bookings) by legacy-compatible code.
alter table public.bookings add column is_multi_service boolean not null default false;

create table public.service_catalog (
  id serial primary key,
  service_kind text not null check (service_kind in ('oil','egr')),
  name text not null check (length(btrim(name)) between 1 and 200),
  price integer not null check (price > 0),
  duration_minutes integer check (duration_minutes between 1 and 1440),
  active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (service_kind, name),
  unique (id, service_kind)
);

create table public.booking_services (
  id serial primary key,
  booking_id integer not null references public.bookings(id) on delete restrict,
  service_kind text not null check (service_kind in ('lpg','oil','egr')),
  catalog_id integer,
  legacy_product_id integer,
  name_snapshot text not null check (length(btrim(name_snapshot)) between 1 and 200),
  price_snapshot integer not null check (price_snapshot > 0),
  work_status text not null default 'pending' check (work_status in ('pending','in_progress','completed','cancelled')),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  work_steps jsonb not null default '{}'::jsonb check (jsonb_typeof(work_steps) = 'object'),
  completed_at timestamptz,
  completed_by jsonb check (completed_by is null or jsonb_typeof(completed_by) = 'object'),
  created_at timestamptz not null default now(),
  unique (booking_id, service_kind),
  foreign key (catalog_id, service_kind) references public.service_catalog(id, service_kind) on delete restrict,
  check ((service_kind = 'lpg' and catalog_id is null) or
         (service_kind in ('oil','egr') and catalog_id is not null and legacy_product_id is null)),
  check ((work_status = 'completed' and completed_at is not null and completed_by is not null) or
         (work_status <> 'completed' and completed_at is null and completed_by is null))
);
create index booking_services_kind_status_idx on public.booking_services(service_kind, work_status);
create index booking_services_catalog_idx on public.booking_services(catalog_id);

create table public.service_branch_capacity (
  id serial primary key,
  branch text not null check (branch in ('16-ын салбар','Нарны замын салбар','3-р салбар')),
  service_kind text not null check (service_kind in ('oil','egr')),
  daily_limit integer not null check (daily_limit between 0 and 100),
  unique (branch, service_kind)
);

-- No capacity is seeded: an unconfigured branch/service is closed by default.
-- Prevent older deployments from modifying a multi-service header by mistake.
create function public.guard_multi_service_header() returns trigger
language plpgsql security invoker set search_path = '' as $guard$
begin
  if old.is_multi_service then
    if current_setting('app.multi_service_write', true) is distinct from '1' then
      raise exception 'Multi-service header requires its dedicated transaction' using errcode = '55000';
    end if;
    if tg_op = 'DELETE' then
      raise exception 'Multi-service order history cannot be deleted' using errcode = '55000';
    end if;
    if not new.is_multi_service then
      raise exception 'Multi-service marker cannot be removed' using errcode = '55000';
    end if;
  elsif tg_op = 'UPDATE' and new.is_multi_service then
    if current_setting('app.multi_service_write', true) is distinct from '1' then
      raise exception 'Multi-service marker requires its dedicated transaction' using errcode = '55000';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$guard$;
revoke all on function public.guard_multi_service_header() from public, anon, authenticated, service_role;
create trigger guard_multi_service_header before update or delete on public.bookings
for each row execute function public.guard_multi_service_header();

-- Access is through existing authenticated Next.js server endpoints, not Data API.
alter table public.service_catalog enable row level security;
alter table public.booking_services enable row level security;
alter table public.service_branch_capacity enable row level security;
revoke all on public.service_catalog, public.booking_services, public.service_branch_capacity from public, anon, authenticated, service_role;
revoke all on sequence public.service_catalog_id_seq, public.booking_services_id_seq, public.service_branch_capacity_id_seq from public, anon, authenticated, service_role;

-- Intentionally no historical backfill. Existing rows have is_multi_service=false.
-- Existing LPG records remain authoritative until compatibility and reconciliation
-- have been implemented. Do not enable new booking routes until capacity and
-- mixed-order payment/reporting logic is tested.

commit;
