const test = require("node:test");
const assert = require("node:assert/strict");
const { notifyAuthorizedReviewers, REGISTRATION_REVIEW_ROLES } = require("../services/registrationNotificationService");

test("member review notifications target only active authorized leadership in the applicant's group", async () => {
  let queryCall;
  const recipients = [
    { id: 1, full_name: "Admin One", email: "admin@example.net", role: "ADMIN" },
    { id: 2, full_name: "Chair One", email: "chair@example.net", role: "CHAIRPERSON" },
  ];
  const sent = [];
  const db = {
    async query(sql, params) {
      queryCall = { sql, params };
      return [recipients];
    },
  };

  const result = await notifyAuthorizedReviewers({
    db,
    applicant: { group_id: 42, full_name: "New Member", email: "new@example.net" },
    sendEmail: async (message) => { sent.push(message); return { mode: "apps_script" }; },
    logger: { warn() {}, error() {} },
  });

  assert.equal(queryCall.params[0], 42);
  assert.deepEqual(queryCall.params[1], REGISTRATION_REVIEW_ROLES);
  assert.match(queryCall.sql, /is_active = 1/);
  assert.match(queryCall.sql, /approval_status = 'APPROVED'/);
  assert.match(queryCall.sql, /email_verified_at IS NOT NULL/);
  assert.deepEqual(sent.map((message) => message.to), ["admin@example.net", "chair@example.net"]);
  assert.equal(sent[0].applicantEmail, "new@example.net");
  assert.deepEqual(result, { recipientCount: 2, sentCount: 2, failedCount: 0 });
});

test("one reviewer email failure does not prevent notifications to other reviewers", async () => {
  const db = {
    async query() {
      return [[
        { id: 1, full_name: "Admin One", email: "admin@example.net", role: "ADMIN" },
        { id: 2, full_name: "Chair One", email: "chair@example.net", role: "CHAIRPERSON" },
      ]];
    },
  };
  const attempted = [];
  const result = await notifyAuthorizedReviewers({
    db,
    applicant: { group_id: 42, full_name: "New Member", email: "new@example.net" },
    sendEmail: async ({ to }) => {
      attempted.push(to);
      if (to === "admin@example.net") {
        const error = new Error("provider unavailable");
        error.code = "APPS_SCRIPT_NETWORK_ERROR";
        throw error;
      }
      return { mode: "apps_script" };
    },
    logger: { warn() {}, error() {} },
  });
  assert.deepEqual(attempted, ["admin@example.net", "chair@example.net"]);
  assert.deepEqual(result, { recipientCount: 2, sentCount: 1, failedCount: 1 });
});

test("no reviewer email is sent when the company has no authorized recipients", async () => {
  const db = { async query() { return [[]]; } };
  let sends = 0;
  const result = await notifyAuthorizedReviewers({
    db,
    applicant: { group_id: 42, full_name: "New Member", email: "new@example.net" },
    sendEmail: async () => { sends += 1; },
    logger: { warn() {}, error() {} },
  });
  assert.equal(sends, 0);
  assert.deepEqual(result, { recipientCount: 0, sentCount: 0, failedCount: 0 });
});

test("review notification requires a valid company group id", async () => {
  await assert.rejects(
    notifyAuthorizedReviewers({ db: { query: async () => [[]] }, applicant: { group_id: 0 } }),
    /valid company group/i,
  );
});
