# Phase 1 — vehicle registry and service catalog (draft)
Scope: additive database foundation; no production data changes, no UI activation.
- Existing bookings, preorders, service visits, payment and LPG capacity remain untouched.
- Vehicles have a normalized unique current plate, optional unique VIN, model and manufacture year.
- Plate identity is provisional; plate reassignment needs an explicit audited workflow before registry writes are enabled. Do not merge historic records automatically or infer a VIN.
- The optional mapping table links historic LPG bookings to vehicles only after human review. Cascade on booking deletion preserves existing booking deletion behavior; vehicle deletion is restricted while linked.
- Service catalog seeds LPG, oil change, EGR cleaning as inactive, with no invented prices/durations. LPG legacy functionality is unaffected.
- No automatic backfill. On 2026-12-02 read-only aggregate inspection found 112 distinct normalized plates and no repeated or conflicting groups. Re-run preflight before any import. Future import must review cancelled/returned records and validate identity, be audited and idempotent.
- New tables use RLS; anon/authenticated receive no access and existing gas_app_runtime gets read-only access. Future mutations must use authorized server routes and audit transaction.
- Next stage: vehicle search/registration UI and API, service order header/items, independent service and payment status, service-specific data and capacity, then controlled historic linking.
## Deployment gates
1. Review the branch and confirm identity, service catalog and migration assumptions.
2. Inspect the existing 0015 catalog checks and feature flag; live schema has 0015 fields not represented in the base Drizzle schema. Do not generate a full schema diff or run the stale Drizzle journal.
3. Run docs/sql/0016_service_foundation_preflight.sql; all three new table names must be absent before one-time migration. Take a verified backup and use a separate staging database (not the production DB).
4. Apply drizzle/0016_service_foundation.sql to staging. Run docs/sql/0016_service_foundation_verification.sql; 3 tables, RLS on each, 3 inactive seed rows, no runtime writes, zero registry/link rows, legacy counts unchanged. Run the existing regression suite, TypeScript, and production build.
5. Only after passing checks and explicit production rollout approval, apply the migration once through authorized admin connection, verify, then merge/deploy if appropriate.
Rollback: redeploy previous app; retain additive tables and history. No destructive down migration.
No production SQL execution or automated test execution is claimed by this draft.
