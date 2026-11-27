"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("notification migration adds persistent, per-user, idempotent notification storage", () => {
  const sql = read("migrations/2026-11-27-persistent-notifications-and-plurality-elections.sql");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS user_notifications/i);
  assert.match(sql, /UNIQUE KEY uq_user_notifications_dedupe \(group_id, user_id, notification_key\)/i);
  assert.match(sql, /FOREIGN KEY \(group_id\) REFERENCES `groups`\(id\)/i);
  assert.match(sql, /FOREIGN KEY \(user_id\) REFERENCES users\(id\)/i);
  assert.match(sql, /archived_at DATETIME NULL/i);
  assert.match(sql, /read_at DATETIME NULL/i);
});

test("notification reads and mutations are scoped to the authenticated group and user", () => {
  const service = read("services/notificationService.js");
  assert.match(service, /WHERE group_id = \? AND user_id = \? AND archived_at IS NULL/i);
  assert.match(service, /WHERE id = \? AND group_id = \? AND user_id = \? AND archived_at IS NULL/i);
  assert.match(service, /WHERE group_id = \? AND user_id = \? AND read_at IS NULL AND archived_at IS NULL/i);
  assert.match(service, /Marking a notification read is idempotent across multiple devices\/tabs/i);
  assert.match(service, /SELECT id FROM user_notifications[\s\S]*WHERE id = \? AND group_id = \? AND user_id = \? AND archived_at IS NULL/i);
  assert.match(service, /WHERE u\.id = \? AND u\.group_id = \?/i);
});

test("share-out preparation, payout payment and new cycle start notify affected members", () => {
  const lifecycle = read("services/cycleLifecycleService.js");
  assert.match(lifecycle, /SHARE_OUT_PAYOUT_PREPARED/);
  assert.match(lifecycle, /SHARE_OUT_PAYOUT_PAID/);
  assert.match(lifecycle, /NEW_SAVINGS_CYCLE_OPENED/);
  assert.match(lifecycle, /notifyAllEligibleMembers/);
});

test("notification endpoints require an authenticated session", () => {
  const routes = read("routes/notificationRoutes.js");
  assert.match(routes, /router\.get\("\/", verifyToken/);
  assert.match(routes, /router\.patch\("\/:notificationId\/read", verifyToken/);
  assert.match(routes, /router\.post\("\/read-all", verifyToken/);
  assert.match(routes, /router\.delete\("\/:notificationId", verifyToken/);
});

test("notifications use a separate private ballot participation record and never expose individual choices", () => {
  const service = read("services/committeeElectionService.js");
  const ballotInsert = service.slice(service.indexOf("INSERT INTO committee_election_ballots"), service.indexOf("INSERT INTO committee_election_ballots") + 500);
  assert.doesNotMatch(ballotInsert, /voter_user_id/);
  assert.match(service, /Your private ballot has been received/);
  assert.match(service, /committee_election_voter_participation/);
});

test("dashboard polls persistent notifications every 30 seconds and does not request desktop permission automatically", () => {
  const dashboard = fs.readFileSync(path.join(root, "..", "Frontend/src/components/Dashboard.jsx"), "utf8");
  const inbox = fs.readFileSync(path.join(root, "..", "Frontend/src/components/Notifications.jsx"), "utf8");
  assert.match(dashboard, /setInterval\(load, 30000\)/);
  assert.match(dashboard, /window\.Notification\.permission === "granted"/);
  assert.match(inbox, /Notification\.requestPermission\(\)/);
  assert.doesNotMatch(dashboard, /Notification\.requestPermission\(\)/);
});

test("new elections use plurality while historical absolute-majority elections retain their stored rule", () => {
  const migration = read("migrations/2026-11-27-persistent-notifications-and-plurality-elections.sql");
  const electionService = read("services/committeeElectionService.js");
  const rules = read("services/committeeElectionRules.js");
  assert.match(migration, /ENUM\('ABSOLUTE_MAJORITY','MOST_VOTES'\)/);
  assert.match(migration, /DEFAULT 'MOST_VOTES'/);
  assert.match(electionService, /majority_rule, nomination_closes_at/);
  assert.match(electionService, /\[group, COMMITTEE_TERM_MONTHS, BALLOT_TYPE, VOTE_RULE/);
  assert.match(electionService, /rule: election\.majority_rule \|\| VOTE_RULE/);
  assert.match(rules, /LEGACY_VOTE_RULE = "ABSOLUTE_MAJORITY"/);
  assert.match(rules, /if \(normalizedRule === LEGACY_VOTE_RULE\)/);
});

test("new notifications produce an in-app toast while keeping the persistent inbox as the source of truth", () => {
  const dashboard = fs.readFileSync(path.join(root, "..", "Frontend/src/components/Dashboard.jsx"), "utf8");
  const inbox = fs.readFileSync(path.join(root, "..", "Frontend/src/components/Notifications.jsx"), "utf8");
  assert.match(dashboard, /setNotificationToasts/);
  assert.match(dashboard, /New CORNESTONE notification/);
  assert.match(dashboard, /openNotificationToast/);
  assert.match(inbox, /mark all read/i);
  assert.match(inbox, /Load older notifications/);
});

test("plurality runoff messaging describes a tie for highest votes rather than an absolute-majority failure", () => {
  const elections = fs.readFileSync(path.join(root, "..", "Frontend/src/components/CommitteeElections.jsx"), "utf8");
  assert.match(elections, /tie for the highest number of valid votes/);
  assert.match(elections, /non-voters abstain/i);
  assert.match(elections, /legacy election/i);
});
