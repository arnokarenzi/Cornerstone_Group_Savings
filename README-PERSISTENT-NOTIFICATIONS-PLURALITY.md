# CORNESTONE: Persistent Notifications + Plurality Committee Elections

This patch adds a persistent, per-member notification inbox and updates new committee elections to use the highest-votes-cast rule. It is designed for the existing CORNESTONE Cloudflare Pages + Pages Function, Render, TiDB Cloud Starter and Google Apps Script deployment.

## Important release order

1. Back up the current project and database.
2. Apply the single TiDB migration below.
3. Extract the code patch at the project root.
4. Run backend tests and frontend lint/build locally.
5. Push the backend changes to `origin` (Render) and frontend changes to `cloudflare` (Pages).
6. Verify the notification inbox and election policy while signed in as both an ordinary member and a leadership user.

**Do not deploy the backend code before the database migration.** The notification routes and workflow hooks expect `user_notifications` to exist.

**Do not run `npm run db:fresh-install`.** This is an additive migration for the existing populated test database.

---

## A. Election policy for new elections

New elections use `MOST_VOTES`:

- Elected offices remain Chairperson, Secretary and Treasurer.
- Each officer's term remains 12 months.
- Ballots remain private.
- Voting is voluntary; there is no minimum turnout/quorum.
- Only valid ballots actually cast count toward candidate totals.
- Members on the frozen voter roll who do not cast a ballot are abstentions; they are not votes against any candidate and do not count toward anyone's total.
- A unique highest vote-getter wins even when their votes are less than 50% of eligible members.
- A tie for the highest total in round one opens a runoff between only the tied leaders.
- If the runoff is tied, or no valid ballots are cast, no one is appointed to that office; a new election is required.
- The frozen eligible-member roll is captured when nominations close. People approved after the roll is frozen cannot enter that election or its runoff.
- Ballot choices remain anonymous. Voter participation is stored separately from ballot records; the published result contains aggregate totals only.

### Backward compatibility

The migration extends `committee_elections.majority_rule` to support `MOST_VOTES` and makes it the default for new rows. It does **not** rewrite historical election rows. Existing rows with `ABSOLUTE_MAJORITY` continue under the rule with which they started. An in-progress historical election is not silently converted midway.

---

## B. Persistent notifications

The new `user_notifications` table stores notifications by company and recipient. It supports:

- Persistent inbox/history.
- Unread counts and notification badges.
- Mark-read, mark-all-read and archive actions.
- Duplicate prevention through a per-user notification key.
- Group and user scoping on creation, retrieval and updates.
- 30-second polling while the CORNESTONE dashboard is open.
- Foreground in-app toast alerts for newly received notifications.
- Optional browser desktop notifications when the user grants permission and the CORNESTONE tab remains open in the background.

The inbox includes events for membership verification/decisions, loan applications and disbursement, payment submissions and decisions, withdrawal and restructuring requests, constitutional proposals/results, nominations, election voting/results, share-out preparation/payment, and new cycle opening.

The notifications are in-app notifications. They do not depend on email deliverability. Existing transactional emails remain separate.

**Browser-notification limitation:** This release does not implement Web Push when the browser is completely closed. True background push requires a service worker, push subscriptions and VAPID credentials; it is a separate feature. In-app notification history remains persistent in TiDB.

---

## C. Back up first

From the project root on Ubuntu:

```bash
cd "$HOME/Desktop/Projects/CORNESTONE Online Savings Platform"
BACKUP="$HOME/cornestone-notifications-plurality-backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP"
cp -a Backend "$BACKUP/"
cp -a Frontend "$BACKUP/"
echo "Backup created at: $BACKUP"
```

Also ensure you have a current TiDB backup/export according to your own backup procedure before applying schema changes.

---

## D. Apply the TiDB migration using the Linux terminal

The migration file in this patch is:

```text
Backend/migrations/2026-11-27-persistent-notifications-and-plurality-elections.sql
```

The target database is the existing test database:

```text
cornestone_friend_test_v2
```

Use the TiDB Starter administrative account for the schema change. The Starter username must include your cluster prefix, for example `2MGESgwSWoyUmhE.root`.

From the project root, run the following command after replacing the hostname:

```bash
mysql \
  --connect-timeout=20 \
  --host="YOUR_TIDB_PUBLIC_HOST" \
  --port=4000 \
  --user="2MGESgwSWoyUmhE.root" \
  --database="cornestone_friend_test_v2" \
  --ssl-mode=VERIFY_IDENTITY \
  --ssl-ca=/etc/ssl/certs/ca-certificates.crt \
  -p \
  < Backend/migrations/2026-11-27-persistent-notifications-and-plurality-elections.sql
```

Enter the TiDB root password at the prompt. Do not place the password in the command or in Git.

The SQL does two things:

1. Extends `committee_elections.majority_rule` to `ENUM('ABSOLUTE_MAJORITY','MOST_VOTES')`, with `MOST_VOTES` as the default for new records. Historical values are preserved.
2. Creates `user_notifications` with per-company/per-user indexes, a deduplication key, and foreign keys to the company and user.

### Verify the migration

Reconnect using the TiDB SQL editor or MySQL CLI and run:

```sql
SELECT COLUMN_TYPE, COLUMN_DEFAULT
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA = 'cornestone_friend_test_v2'
  AND TABLE_NAME = 'committee_elections'
  AND COLUMN_NAME = 'majority_rule';
```

Expected: the enum contains both `ABSOLUTE_MAJORITY` and `MOST_VOTES`; the default is `MOST_VOTES`.

Check that prior election values have not been rewritten:

```sql
SELECT majority_rule, COUNT(*) AS elections
FROM committee_elections
GROUP BY majority_rule;
```

Check the notification table:

```sql
SHOW CREATE TABLE user_notifications;
SELECT COUNT(*) AS notification_rows FROM user_notifications;
```

The table may initially contain zero notification rows; new workflow events will populate it.

If the migration reports an error partway through, stop and inspect the result. Do not blindly rerun the SQL. The `CREATE TABLE IF NOT EXISTS` is repeat-safe, but inspect the column definition and table state before retrying the `ALTER TABLE` or any partial execution.

---

## E. Extract the application patch

Extract the downloaded ZIP into the project root (the folder containing `Backend` and `Frontend`):

```bash
cd "$HOME/Desktop/Projects/CORNESTONE Online Savings Platform"
unzip -o "$HOME/Downloads/Cornestone_Persistent_Notifications_and_Plurality_Elections_Patch.zip"
```

Do not extract it inside `Backend` or `Frontend`; preserve the paths inside the ZIP.

---

## F. Run local tests

Backend:

```bash
cd Backend
npm ci
npm test
npm run check:syntax
```

Expected for this patch:

```text
# tests 135
# pass 135
# fail 0
```

The syntax checker should report 104 backend JavaScript files passed.

Frontend:

```bash
cd ../Frontend
npm ci
npm run lint
npm run build
```

The frontend lint and Vite build must pass on your computer before pushing. The prepared environment used for creating this patch could parse all 21 frontend JavaScript/JSX files, but dependency installation timed out there, so a complete frontend lint/build is not claimed here.

---

## G. Push to both GitHub repositories

The local project has two remotes:

- `origin`: Render backend repository.
- `cloudflare`: Cloudflare Pages frontend repository.

Return to the project root:

```bash
cd "$HOME/Desktop/Projects/CORNESTONE Online Savings Platform"
```

Stage the patch files:

```bash
git add \
  Backend/migrations/2026-11-27-persistent-notifications-and-plurality-elections.sql \
  Backend/services/notificationService.js \
  Backend/routes/notificationRoutes.js \
  Backend/services/committeeElectionRules.js \
  Backend/services/committeeElectionService.js \
  Backend/routes/authRoutes.js \
  Backend/services/loanApplicationService.js \
  Backend/services/memberPaymentService.js \
  Backend/services/withdrawalService.js \
  Backend/services/loanRestructuringService.js \
  Backend/services/constitutionService.js \
  Backend/services/cycleLifecycleService.js \
  Backend/server.js \
  Backend/test/committeeElectionRules.test.js \
  Backend/test/notificationInbox.test.js \
  Frontend/src/components/Notifications.jsx \
  Frontend/src/components/Dashboard.jsx \
  Frontend/src/components/CommitteeElections.jsx
```

Review before committing:

```bash
git status --short
git diff --cached --stat
```

Make sure no `.env`, `.dev.vars`, database password, JWT secret or Apps Script token is staged.

Commit and push:

```bash
git commit -m "Add persistent notifications and plurality committee elections"
git push origin main
git push cloudflare HEAD:main
```

Render should deploy the backend from `origin`; Cloudflare Pages should build the frontend from `cloudflare`.

---

## H. Post-deployment checks

### 1. Notifications

Sign in as an ordinary member and an administrator/committee member.

- The sidebar should show a Notifications item and unread badge.
- The header should also show an unread count.
- Open Notifications to see persisted notification history.
- Mark one notification read; confirm the unread count decreases.
- Mark all as read and archive a notification.
- In two sessions, create a workflow event in one session; the other should refresh its notification inbox within about 30 seconds.
- A foreground in-app toast should appear for newly received events.
- To enable browser desktop alerts, the user must explicitly click “Enable desktop alerts” and grant browser permission. If the tab is in the background while still open, new items can produce native desktop notifications.

### 2. Election policy

Existing active or historical elections with `ABSOLUTE_MAJORITY` continue under that rule. Do not use an old election to test the new rule.

Start a **new** election after the updated migration and backend are deployed. It should show:

- Chairperson, Secretary and Treasurer.
- 12-month terms.
- Private ballots.
- Voluntary voting; no minimum turnout or 50% threshold.
- Non-voters shown as abstentions, not as votes against anyone.
- A unique highest vote-getter appointed automatically.
- A tie at the top in round one sends only tied leading candidates to a runoff.
- A tied runoff or no valid ballots results in no appointment for that office.

Test with dummy members and test data before relying on the result for real governance.

### 3. Role assignment and privacy

- Elected winners receive the relevant role only after the election result and the existing handover checks are complete.
- Winners must sign in again for their refreshed role to be recognized.
- Individual ballot choices must never appear in notifications or public results.
- The results screen displays aggregate vote counts and abstentions only.

---

## I. Deployment notes

- No new Render environment variables are required.
- No new Cloudflare environment variables are required.
- No new Google Apps Script deployment is required.
- Do not rerun the fresh database installer or re-provision the company administrator.
- Keep the existing TiDB `CHECK` and foreign-key enforcement settings enabled.
- Notification polling is every 30 seconds while the dashboard is open. This is near-real-time polling, not a Web Push service while the browser is fully closed.
