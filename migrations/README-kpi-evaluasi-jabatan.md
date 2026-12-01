# KPI Evaluasi Jabatan — rollout notes

## Intended policy
- Rolling 90-day evaluation window.
- At least 5 audit records per crew before a recommendation is generated.
- Average < 2.50: downward review candidate; not an automatic demotion.
- Average > 3.70: promotion candidate; not an automatic promotion.
- 2.50 through 3.70 inclusive: monitor.
- Under 5 records: insufficient data.
- Approval and personnel action remain manual and require authorized decision-makers.
- SPV Area is not a crew target position.

## Data integrity
- KPI uses stable crew UUID linkage (audits.crew_id), not display name.
- Backfill only attaches records where the normalized crew name uniquely matches one master crew record.
- Ambiguous and unmatched audit history remains unlinked for manual review.
- Do not link audit records based on outlet alone or fuzzy name matching without human review.

## Rollout order
1. Run the read-only preflight SQL in Supabase and save the results.
2. Confirm the actual live schema and RLS policies. This branch's baseline schema is not proof of the live database state.
3. Review duplicate/unmatched crew names and plan manual resolution.
4. Run the migration in Supabase only after the review.
5. Verify the linked/unlinked audit counts and view access for GM, OM, HR, SPV Area and Headbar.
6. Implement the tab and approval workflow in the application.
7. Test with non-production accounts and representative data.
8. Merge to main and deploy only after successful tests.

## Access note
The KPI and review views are security-invoker views. They depend on base-table RLS policies and explicit authenticated grants. Confirm the current live RLS policy behavior before applying. Do not grant anon access.
