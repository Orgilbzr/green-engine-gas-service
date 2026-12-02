# Multi-service booking: implementation design (2026-12-02)

Status: additive SQL draft and standalone domain helpers implemented; not migrated or integrated with live booking routes. Keep the existing production LPG workflow intact.

## Audit
- app/page.tsx: one productId, totalPrice, advance, vehicle and branch/date/time.
- app/api/bookings/route.ts: active product required; server derives totalPrice; transaction checks duplicate plate/time and daily capacity.
- db/schema.ts: bookings has LPG programming/installation/handover flags; service_visits purpose restricted to programming/installation/inspection/other; products has one price. Existing notes, audit, payment and preorder behavior must remain compatible.
- Production metadata: 112 bookings, 85 service visits, 45 pre-bookings, 6 products at audit time. No customer data fetched or modified.

## Proposed model
- Retain bookings as order header and existing LPG fields. Add booking_services as child rows with service_kind (lpg/oil/egr), product reference where applicable, name and price snapshots, work status, completion timestamp/actor. Use foreign keys, indexes, money checks and RLS; keep application authorization server-side.
- Add service details for oil (odometer, oil grade/name, liters, filter options, next-service km/date), EGR (selected components, diagnosis, outcome, mechanic note). Validate units and optional vs required fields server-side. Catalog prices and scheduling configuration administered separately; no invented prices or branch limits.
- Do not duplicate existing LPG bookings into another order. Before migration determine which historical product rows are LPG and reconcile counts/amounts; backfill idempotently. Header totals must equal service line totals; preserve historical prices and existing payments. Existing LPG product reference and workflow remain compatible for older clients.
- Payment amounts remain on the header; reports distinguish service sales from cash collected and outstanding balance. Never count the same order payment once per service.

## UI
One order with one or more services; preserve the existing 4 sections. Choose service types before service-specific fields. Vehicle plate history and optional odometer in section 2; service catalog selection and totals in section 4. LPG only remains the default for compatibility. Hide irrelevant fields and do not require LPG product for oil/EGR-only order. Capture actual work details at completion if not known at booking time.
- LPG: existing programming / installation / handover.
- Oil: service performed / checked; next-service reminder based on approved interval.
- EGR: disassembly / cleaning / reassembly and check.
- Dashboard filters by service and branch. Mixed orders appear in applicable service counts but count once in total orders and balances.
- Preserve existing mechanic access (read-only unless the owner explicitly approves change); admin/operator writes audited.

## Capacity / duplicate rules
Existing 3-per-branch-day constraint is LPG-specific operationally; do not consume or alter this limit for oil/EGR until the owner confirms staffing/bays, duration and capacity rules. Preserve exact plate/date/time uniqueness on order header; multiple services are child rows of a single order. Investigate database constraints and triggers before changing scheduling. Do not weaken concurrency protection.

## Rollout
1. Add compatible schema, API validation, catalog and backfill migration on isolated test database; no production changes.
2. Update form, edit, scheduling, workflow, filters, reports, exports, authz, audit and preorders. Use transactional writes and server price validation.
3. Test LPG-only regression, oil-only, EGR-only, mixed order, duplicate/concurrent submissions, capacity, permissions, payment reconciliation, mobile iOS date/time overflow and rollback.
4. Preview deployment using isolated data; verify build and UI. Review owner decisions on branch capacity, catalog prices, intervals and roles before enabling new services in production.
5. Review backup/recovery, apply additive migration, verify old and new data and deploy only tested code.

## Phase 1 implementation status
- `db/drafts/multi-service-booking.sql`: review-only additive DDL for independent oil/EGR catalog and booking service lines, with RLS and explicit Data API revocations. Not registered in migration journal or applied to any database.
- `app/multi-service-domain.mjs`: pure pricing and validation helpers, using trusted catalog rows and integer MNT. One line per service kind; inactive catalog rows are rejected; prices are snapshotted; oil/EGR details validated. 18 direct function-level cases passed in development; a Node test file is committed, but repository test suite/build not executed (isolated shell cannot resolve GitHub).
- Historical audit: 112 rows across seven distinct product-name snapshots; all positive prices. Current catalog has six entries, so preserve legacy name/price and do not join to current price for backfill. No backfill yet. Existing DB booking-number and manufacture-year insert triggers and booking capacity/plate uniqueness were inspected read-only.
- New service catalog rows default inactive until owner configures pricing. No changes to existing products, bookings, or their constraints. App DB role and migration compatibility need verification on isolated database. No deployment or merge.
- Remaining: implement server integration and transaction/authorization tests, capacity rules, form, management UI, reports and data reconciliation. Keep feature unavailable until all are ready.
