"use strict";

const { sendPendingMemberReviewEmail } = require("./emailService");

// Keep this list aligned with the roles allowed by GET/PATCH /api/auth/registrations.
const REGISTRATION_REVIEW_ROLES = Object.freeze([
  "TREASURER",
  "SECRETARY",
  "CHAIRPERSON",
  "ADMIN",
]);

async function notifyAuthorizedReviewers({
  db,
  applicant,
  sendEmail = sendPendingMemberReviewEmail,
  logger = console,
}) {
  const groupId = Number(applicant?.group_id);
  if (!Number.isSafeInteger(groupId) || groupId <= 0) {
    throw new Error("A valid company group is required to notify registration reviewers.");
  }

  const [reviewers] = await db.query(
    `SELECT id, full_name, email, role
     FROM users
     WHERE group_id = ?
       AND role IN (?)
       AND is_active = 1
       AND approval_status = 'APPROVED'
       AND email_verified_at IS NOT NULL
       AND email IS NOT NULL
       AND TRIM(email) <> ''
     ORDER BY CASE role
       WHEN 'ADMIN' THEN 0
       WHEN 'CHAIRPERSON' THEN 1
       WHEN 'SECRETARY' THEN 2
       WHEN 'TREASURER' THEN 3
       ELSE 4 END, id ASC`,
    [groupId, REGISTRATION_REVIEW_ROLES],
  );

  if (!reviewers.length) {
    logger.warn?.("[member-review-notification-no-reviewers] No active, approved, verified leadership recipient exists.");
    return { recipientCount: 0, sentCount: 0, failedCount: 0 };
  }

  // Send one message per reviewer so recipients' email addresses are not exposed to one another.
  const outcomes = await Promise.allSettled(reviewers.map((reviewer) => sendEmail({
    to: reviewer.email,
    reviewerName: reviewer.full_name,
    applicantName: applicant.full_name,
    applicantEmail: applicant.email,
  })));

  let sentCount = 0;
  let failedCount = 0;
  outcomes.forEach((outcome, index) => {
    if (outcome.status === "fulfilled") {
      sentCount += 1;
    } else {
      failedCount += 1;
      const errorCode = String(outcome.reason?.code || "EMAIL_DELIVERY_FAILED").slice(0, 80);
      logger.error?.("[member-review-notification-recipient-failed]", {
        reviewerRole: reviewers[index].role,
        errorCode,
      });
    }
  });

  return { recipientCount: reviewers.length, sentCount, failedCount };
}

module.exports = { notifyAuthorizedReviewers, REGISTRATION_REVIEW_ROLES };
