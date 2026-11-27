# CORNESTONE My Action Centre

This patch adds a role-aware, member-specific Action Centre to the existing CORNESTONE dashboard.

## What members see

The Action Centre groups current workflow items into:

- **Do these first** — decisions or tasks requiring the signed-in user's action, sorted by priority and deadline.
- **Coming up** — near-term contribution windows and open nomination windows.
- **Waiting for someone else** — the user's submitted applications, payments, withdrawals and restructuring requests that are pending another person's action.
- **Recent updates** — recent decisions and outcomes (normally retained in the feed for up to 14 days by the underlying workflow queries).

The dashboard overview shows a compact set of the next steps. The sidebar and header bell show the current action-required count. The full Action Centre is available from the sidebar. A task's button opens the relevant existing CORNESTONE screen.

## Included workflow signals

- Pending Constitution member votes and legacy-constitution ratification reminders.
- Committee election nomination responses, private voting reminders, open nomination periods and election-start reminders for eligible leaders.
- Savings contribution windows, calculated using the company's configured meeting interval, window length and timezone.
- Verified membership applications waiting for an authorized committee decision (leadership only).
- Loan applications waiting for review and approved applications awaiting actual disbursement (leadership only).
- Payment submissions awaiting confirmation by the specifically designated receiving committee member.
- Withdrawal and loan-restructuring requests waiting for committee action (leadership only).
- Cycle-closing tasks (leadership only).
- The signed-in member's own loan-application, payment, withdrawal and restructuring statuses.
- The signed-in member's loans due within seven days or overdue, and outstanding fines.

Member-specific information is filtered by the authenticated company and user. Leadership queues are shown only to leadership roles. Individual election ballot choices are never exposed by this endpoint.

## Refresh behaviour and limitations

- The Action Centre is built from the current state of existing CORNESTONE workflows; it does not create duplicate financial records or alter approval decisions.
- It refreshes automatically about once per minute while the dashboard is open and can be refreshed manually.
- Items disappear when the underlying workflow is resolved. Recent outcomes are shown for a limited period.
- This is an in-app Action Centre, not browser push notifications. It does not notify a member when the app is closed or the member is signed out. Browser push or email notifications can be added as a separate future feature.
- The Action Centre endpoint is read-only. In particular, election-state advancement remains in the existing Committee Elections workflow and is not triggered by the one-minute notification polling request.

## Files in this patch

- `Backend/server.js` — mounts the new authenticated API route.
- `Backend/routes/actionCenterRoutes.js` — `GET /api/action-center` endpoint.
- `Backend/services/actionCenterRules.js` — validation, ordering and summary helpers.
- `Backend/services/actionCenterService.js` — role-aware, company-scoped workflow aggregation using existing database tables.
- `Backend/test/actionCenterRules.test.js` — unit tests for Action Centre item validation, ordering and counts.
- `Frontend/src/components/ActionCenter.jsx` — Action Centre user interface.
- `Frontend/src/components/Dashboard.jsx` — sidebar/header badges, overview summary, full-page route and 60-second polling.

## Installation

1. Back up the project or commit your current working state.
2. Extract this ZIP at the CORNESTONE project root (the directory containing `Backend` and `Frontend`). Preserve the folder paths.
3. No TiDB migration is required. No new environment variables are required.
4. From `Backend`, run:

   ```bash
   npm test
   npm run check:syntax
   ```

5. From `Frontend`, run:

   ```bash
   npm ci
   npm run lint
   npm run build
   ```

6. From the project root, review and commit the seven application files. Push the backend update to the Render source repository (`origin`) and the frontend update to the Cloudflare Pages repository (`cloudflare`):

   ```bash
   git add Backend/server.js \
     Backend/routes/actionCenterRoutes.js \
     Backend/services/actionCenterRules.js \
     Backend/services/actionCenterService.js \
     Backend/test/actionCenterRules.test.js \
     Frontend/src/components/ActionCenter.jsx \
     Frontend/src/components/Dashboard.jsx

   git commit -m "Add role-aware CORNESTONE Action Centre"
   git push origin main
   git push cloudflare HEAD:main
   ```

7. Wait for both Render and Cloudflare Pages deployments to succeed.

## Deployment verification

- Sign in to CORNESTONE. The Action Centre should appear in the dashboard sidebar and header.
- Open the Action Centre. It calls `GET /api/action-center` using the existing HttpOnly session cookie through the Cloudflare Pages Function.
- From the browser developer console, while signed in, this can be checked with:

  ```javascript
  fetch('/api/action-center', { credentials: 'include' })
    .then(async (response) => ({ status: response.status, body: await response.json() }))
    .then(console.log);
  ```

- Expected successful response: HTTP 200 and a JSON object with `success: true`, `items`, `summary`, `generatedAt` and `refreshAfterSeconds`.
- An unsigned request should return HTTP 401; the endpoint is not public.
- Confirm that a member sees only their own waiting items and that leadership queues appear only to authorized leaders.

## Notes

This patch does not change the existing Constitution, election, loan, withdrawal, contribution, passbook or member-approval rules. It provides a consolidated view and navigation to those existing workflows.
