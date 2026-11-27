# CORNESTONE Democratic Committee Elections — Phase 10

This patch adds democratic elections for the three selected elected offices:

- Chairperson (`CHAIRPERSON`)
- Secretary (`SECRETARY`)
- Treasurer (`TREASURER`)

The selected term is 12 months. Ballots are private. The election uses the same absolute-majority helper as Constitution voting (`Math.floor(eligibleMembers / 2) + 1`).

## Election policy implemented

- Nomination window: 7 days.
- Initial voting window: 7 days.
- Runoff window: 7 days.
- Voters: active, approved, email-verified users in the company, matching the current Constitution voting eligibility query.
- The eligible voter list is frozen when nominations close. The same snapshot and absolute-majority denominator are used for the first round and any runoff. Members approved after voting opens cannot enter that election's voter roll.
- Candidates must be active, approved and email-verified. A candidate may stand for one elected office per election. A person nominated by someone else must accept before nominations close; self-nomination is accepted immediately.
- A candidate must obtain an absolute majority of the frozen eligible voter roll. If no one gets it in round one and at least two eligible candidates remain, the top two proceed to a runoff; all candidates tied at the second-place cutoff are retained. If only one candidate remains without a majority, no new winner is appointed. An existing office holder is not removed solely because a new candidate failed to obtain a majority; the position is filled when a later successful election appoints a successor, subject to any recorded term expiry. A runoff also requires an absolute majority. If no one obtains it, no new winner is appointed and a new election is required.
- A candidate who becomes inactive, unapproved, unverified, or holds another elected office before voting ends is marked `DISQUALIFIED` and cannot receive a ballot.
- Members may vote once per office per round. Participation is recorded separately from the anonymous ballot. The ballot table has no voter ID, participation ID or cast timestamp; only aggregate results are published after the result is final or a role handover is pending.
- When a winner is confirmed, the previous holder is demoted to `MEMBER`, the winner receives the elected role, and both relevant session token versions are invalidated. The winner must sign in again to receive the existing role-based Leadership Terminal access.
- Elected terms end 12 months after appointment. If an outgoing officer still has pending payment confirmations assigned to them, role transfer or expiry waits for that handover to clear.
- `ADMIN` remains the non-elected technical/bootstrap administrator. It is not one of the three elected offices. The ordinary API endpoint for manually assigning an elected office now returns HTTP 410; elected roles are assigned by election results.

## Important constitutional prerequisite

The first election can only be started after the current Constitution & Rules record has `approval_method = 'MEMBER_VOTE'`. This avoids starting committee elections under rules that were only imported as legacy settings. If the current constitution is still `LEGACY_IMPORTED`, use the existing Constitution & Rules workflow to submit the rules for member-vote ratification first. Do not change the database field manually.

## Files in this patch

- `Backend/migrations/2026-11-27-phase10-democratic-committee-elections.sql`
- `Backend/services/committeeElectionRules.js`
- `Backend/services/committeeElectionService.js`
- `Backend/routes/committeeElectionRoutes.js`
- `Backend/middleware/auth.js`
- `Backend/routes/authRoutes.js`
- `Backend/server.js`
- `Backend/test/committeeElectionRules.test.js`
- `Frontend/src/components/CommitteeElections.jsx`
- `Frontend/src/components/CommitteeManagement.jsx` (legacy manual appointment UI retired)
- `Frontend/src/components/Dashboard.jsx`

No package dependency or new environment variable is required.

## Apply to an existing TiDB Cloud database

**Back up the database first.** This is an additive migration; it creates seven new tables and does not alter financial tables or existing users.

1. Open TiDB Cloud SQL Editor using the cluster administrator account.
2. Select the database used by Render (currently expected to be `cornestone_friend_test_v2`).
3. Check whether any Phase 10 tables already exist:

   ```sql
   SELECT TABLE_NAME
   FROM INFORMATION_SCHEMA.TABLES
   WHERE TABLE_SCHEMA = 'cornestone_friend_test_v2'
     AND TABLE_NAME IN (
       'committee_elections',
       'committee_election_eligible_voters',
       'committee_election_races',
       'committee_election_candidates',
       'committee_election_voter_participation',
       'committee_election_ballots',
       'committee_office_terms'
     )
   ORDER BY TABLE_NAME;
   ```

4. If none exist, open `Backend/migrations/2026-11-27-phase10-democratic-committee-elections.sql` and execute its seven `CREATE TABLE` statements in order in the selected database. If your SQL editor accepts multi-statement scripts, you can paste the full migration. If some statements succeed and a later one fails, **do not rerun the entire file blindly**; check which tables exist and resolve the failure first.
5. Confirm all seven tables now exist by rerunning the query above.
6. The existing `cornestone_app` grant on `cornestone_friend_test_v2.*` covers these new tables. The migration itself should be run with the cluster administrator account.

Do not apply this migration to the old partially installed database. Apply it to the database currently configured in Render.

## Apply the code patch

1. Back up the files listed above from your local project.
2. Extract this patch ZIP at the project root (the folder that contains `Backend` and `Frontend`). It overlays only the listed files.
3. Run backend tests:

   ```bash
   cd Backend
   npm test
   npm run check:syntax
   ```

4. Run frontend checks:

   ```bash
   cd ../Frontend
   npm ci
   npm run lint
   npm run build
   ```

5. Commit and push to both existing repositories because Render and Cloudflare Pages use separate GitHub repositories in the current setup:

   ```bash
   cd ..
   git add Backend/migrations Backend/services/committeeElectionRules.js \
     Backend/services/committeeElectionService.js Backend/routes/committeeElectionRoutes.js \
     Backend/middleware/auth.js Backend/routes/authRoutes.js Backend/server.js \
     Backend/test/committeeElectionRules.test.js \
     Frontend/src/components/CommitteeElections.jsx \
     Frontend/src/components/CommitteeManagement.jsx \
     Frontend/src/components/Dashboard.jsx
   git commit -m "Add democratic committee elections"
   git push origin main
   git push cloudflare HEAD:main
   ```

6. Wait for Render and Cloudflare Pages deployments to finish. The migration must be applied before the new backend version is deployed because authentication now checks the committee office-term table for elected officers.

## Verify before starting the first election

After deployment, sign in and open **Committee Elections**. The API should load without a missing-table error.

Check the current constitution's approval method (read-only):

```sql
SELECT id, status, approval_method, version_number
FROM group_constitutions
WHERE group_id = YOUR_GROUP_ID AND status = 'CURRENT'
ORDER BY version_number DESC;
```

If the current row says `LEGACY_IMPORTED`, first ratify the current Constitution & Rules through the existing member-voting workflow. An election organizer (ADMIN or a current elected committee officer) can then start an election.

## How members use it

1. A current organizer starts an election from **Committee Elections**.
2. Nominations remain open for seven days.
3. A member may self-nominate or nominate another eligible member. A nominee must accept a nomination submitted by someone else.
4. When nominations close, the eligible voter roll is frozen and seven-day voting opens.
5. Each eligible member casts one private ballot for each office. Individual choices are not displayed or stored against voter identities.
6. Results remain hidden while voting is open.
7. A round-one candidate with an absolute majority is elected. Otherwise, the top two (including cutoff ties) enter a seven-day runoff.
8. The runoff also requires an absolute majority. If no candidate reaches it, no new appointment is made; run a new election for that office.
9. Confirmed winners automatically receive their role and the existing role-based committee dashboard access. They must sign out and sign in again.

The 12-month term starts when the winner's role is assigned. Election code preserves outstanding payment confirmations assigned to outgoing officers by delaying a role handover until those pending confirmations are completed.

## Validation performed for this patch

- Backend automated tests: 126 expected after final patch application.
- Backend syntax check: all backend JavaScript files.
- Changed React JSX files were parsed successfully with the TypeScript JSX parser in the preparation environment. A full Vite production build and ESLint run must still be performed on the project machine because frontend dependency installation timed out in the preparation environment.
- No connection to the user's live TiDB database was made and no Render/Cloudflare deployment was performed by this patch preparation.
