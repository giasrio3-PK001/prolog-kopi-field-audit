# KPI Evaluasi Jabatan — rollout notes

## Intended policy
- Rolling 90-day evaluation window.
- At least 5 audit sessions per crew before a recommendation is generated; indicator rows are not sessions.
- For new audits, one non-null `audit_group_id` represents one session.
- Legacy audits without `audit_group_id` are provisionally grouped by crew, date, outlet, and auditor. Treat this count as an estimate, not verified historical session identity.
- Average < 2.50: downward review candidate; not an automatic demotion.
- Average > 3.70: promotion candidate; not an automatic promotion.
- 2.50 through 3.70 inclusive: monitor.
- Under 5 records: insufficient data.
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
- KPI average score is calculated across indicator rows; the minimum-data threshold is calculated from sessions.
- Legacy session grouping can overcount or undercount if one real session spans different dates/outlets/auditors, or separate sessions share the same grouping fields.
- Legacy backfill only attaches records where normalized name uniquely matches exactly one master crew.
- Ambiguous and unmatched audit history remains unlinked for review.
- Do not link audit records based on outlet alone or fuzzy name matching without human review.
- KPI uses one current active assignment for the displayed current outlet; historical audit outlet is retained on each audit row.
- Average score is calculated across indicator ratings; the minimum-sample gate uses distinct inferred/explicit audit sessions.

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
- Migration has not been executed in production Supabase.
- App changes remain on development branch until validation.
