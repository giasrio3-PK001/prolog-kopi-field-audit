# KPI Evaluasi Jabatan — rollout notes

## Intended policy
- KPI uses a rolling window of exactly 90 calendar dates, inclusive of today and the prior 89 dates.
- A crew must have at least 90 calendar days of observed valid audit history, starting from the crew's first valid scored audit.
- A crew must have valid indicator ratings on at least 30 distinct dates within the rolling 90-day window.
- Multiple valid audit sessions on the same date count as one active day for eligibility.
- Every valid indicator-rating row in the 90-day window contributes equally to the KPI average; session count is informational only.
- Incomplete, invalid, unscored, and future-dated rows do not count as valid evidence.
- Data exists but eligibility is not met: `INSUFFICIENT_DATA`. No valid ratings in the rolling window: `NO_DATA`.
- Average < 2.50: downward review candidate; not an automatic demotion.
- Average > 3.70: promotion candidate; not an automatic promotion.
- 2.50 through 3.70 inclusive: monitor.
- Approval and personnel action remain manual and require authorized decision-makers.
- SPV Area is not a crew target position.

## Live schema confirmed
- `crews.crew_id` is text and is the master crew primary key.
- `crews.name` is text.
- `crew_assignments.crew_id` references `crews.crew_id`.
- `audits.crew` stores the crew name as text; current app development adds `audits.crew_id` (text) for identity linkage.
- `current_crew_assignments` is a view based on active assignments.
- There is no `crews.id` UUID or `crews.outlet` column in the confirmed schema.

## Data integrity
- KPI uses stable text `crew_id` linkage, not display name.
- A non-empty `audit_group_id` identifies one session per crew; indicator rows in the same group count as one session.
- Legacy rows without `audit_group_id` are conservatively grouped by `crew_id + audit_date + outlet + auditor`. This can merge separate same-day sessions by the same auditor at the same outlet; legacy data cannot reliably disambiguate them.
- KPI average score is calculated across all valid indicator-rating rows. `audit_session_count_90d` is informational only and never qualifies or blocks a recommendation.
- Legacy session grouping can overcount or undercount if one real session spans different dates/outlets/auditors, or separate sessions share the same grouping fields.
- Legacy backfill only attaches records where normalized name uniquely matches exactly one master crew.
- Ambiguous and unmatched audit history remains unlinked for review.
- Do not link audit records based on outlet alone or fuzzy name matching without human review.
- KPI uses one current active assignment for the displayed current outlet; historical audit outlet is retained on each audit row.
- Average score is calculated across valid indicator ratings; distinct inferred/explicit audit sessions are retained only as informational context.

## Rollout order
1. Run the read-only crew mapping review SQL and review its results.
2. Confirm the live schema and access policies (checks already completed for the main tables).
3. Only then run the migration in Supabase manually.
4. Verify linked/unlinked audit counts and view access for management and outlet-scoped users.
5. Continue UI for KPI, review and promotion/downward request approvals.
6. Test on a development/preview deployment with non-production accounts.
7. Merge to main and deploy only after tests succeed.

## Access note
The KPI and review views are security-invoker views. They depend on base-table RLS policies and explicit authenticated grants. Do not grant anon access.

## Development status
- App audit form now selects crew by `crew_id` and includes it on new audit records.
- SQL migration was adapted to the confirmed schema.
- The initial 2026-12-23 accumulated-indicator patch was applied to Supabase Development, then superseded by the 30-active-day eligibility migration.
- The current patch is `manual-patches/2026-12-23-kpi-90d-30-active-days.sql`; it has been applied and verified in Development only. Production remains unchanged.

## Audit-session V1 rollout — 2026-12-02

The audit-session work is a separate schema change from the KPI rollout above.
It must be validated in the Development Supabase project before any production release.

### Files and required order

1. `2026-12-02_create-audit-sessions.sql`
   - Creates the parent `audit_sessions` table.
   - Backfills only the 22 verified legacy `audit_group_id` groups.
   - Leaves the 65 legacy rows with NULL group IDs untouched.
   - Adds authenticated SELECT/INSERT grants, outlet-scoped RLS policies, and
     `audit_sessions` membership in `supabase_realtime`.
   - Adds a deferred integrity trigger that rejects a parent session with no indicator rows.
2. `2026-12-02_create-audit-session-rpc.sql`
   - Adds the atomic parent-plus-indicator RPC.
   - Uses SECURITY INVOKER and an idempotency fingerprint.
   - Validates indicator membership/uniqueness and evidence paths owned by the caller.
   - Does not create coaching actions.
3. `2026-12-02_harden-audit-evidence-storage.sql`
   - Keeps the bucket private and limits uploads to JPEG, max 5 MB.
   - Requires uploads under `evidence/<auth-user-id>/`.
   - Allows deletion only for the uploader's own evidence that is not referenced
     by any audit row, checked through a narrowly scoped SECURITY DEFINER helper.
   - Leaves the existing private SELECT policies in place and adds no UPDATE policy.

Deploy the matching branch application only after all three migrations have
been applied and verified in Development. The application now stores the
uploaded Storage path, binds each pending queue to its creating user, persists
the session UUID before the RPC attempt, restores pending sessions after reload,
and retries with the same payload. The service
worker cache was bumped to `prolog-field-audit-v10-audit-validation`.

### Mandatory Development checks

- Confirm `audit_sessions` exists, RLS is enabled, and authenticated has
  SELECT/INSERT but not UPDATE/DELETE.
- Confirm `audit_sessions` appears in `supabase_realtime`.
- Confirm the RPC is SECURITY INVOKER and executable by authenticated only.
- Confirm `audit-evidence` remains private, with JPEG/5 MB bucket limits.
- Confirm upload INSERT is restricted to the caller's own evidence folder.
- Confirm DELETE rejects linked evidence and allows only the caller's own
  unlinked upload.
- Test a timeout/retry using the same session UUID, then confirm exactly one
  parent session and the expected indicator rows.
- Test one partial-score session to ensure unscored indicators do not force
  session priority to HIGH.

No migration in this branch has been executed against Supabase as of this note.

 
## KPI evaluation implementation — 2026-12-23

### Rule
- Evaluation uses an exact rolling window of 90 calendar dates, inclusive of today and the prior 89 dates.
- Observation maturity requires at least 90 calendar days since the crew's first valid scored audit.
- Evaluation eligibility additionally requires at least 30 distinct active audit dates in the rolling 90-day window.
- Multiple valid audits on one calendar date count as one active day.
- Every valid indicator-rating row contributes equally to the KPI average. Session count is informational only.
- No valid rating in the rolling window: `NO_DATA`. Some valid ratings but either gate not met: `INSUFFICIENT_DATA`.
- Thresholds remain unchanged: below 2.50 = downward review candidate; above 3.70 = promotion candidate; 2.50 through 3.70 inclusive = monitor.
- Automatic cases remain recommendations only; SPV Area investigation and management review/approval remain required.

### Database and verification
- Development project: `prolog-kopi-field-dev`.
- Migration: `kpi_90d_30_active_days_20261223`.
- View `crew_kpi_90d` remains `security_invoker=true`.
- The sync function retains authentication and the allowed-role gate (`gm`, `om`, `hr`, `spv_area`, `spv_kitchen`); `anon` cannot execute it.
- System-generated pending cases are auto-cancelled only when not eligible and no investigation/review has started. The cases remain in history with a system resolution note.
- Production is not modified. Apply the current SQL patch to Production only through a separately approved production migration after Preview and role testing pass.
