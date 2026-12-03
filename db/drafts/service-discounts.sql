-- Additive, review-only. Existing bookings keep their existing net price.
begin;
alter table public.booking_services
  add column list_price_snapshot integer,
  add column discount_percent integer not null default 0;
alter table public.booking_services add constraint booking_services_discount_check
  check (discount_percent between 0 and 99 and
    ((list_price_snapshot is null and discount_percent=0) or
     (list_price_snapshot is not null and list_price_snapshot>0 and
      price_snapshot=list_price_snapshot-round(list_price_snapshot::numeric*discount_percent/100))));
commit;
