/**
 * CORNESTONE Co.LTD. free demo email bridge.
 * Deploy as a web app that executes as the deploying account and allows Anyone
 * to access it. Calls are authenticated by a high-entropy shared secret stored
 * in Script Properties and supplied only by the backend server.
 *
 * This is intended for demonstrations, not a production financial service.
 */
const SECRET_PROPERTY = "CORNESTONE_EMAIL_SHARED_SECRET";
const DAILY_SENT_DAY_PROPERTY = "CORNESTONE_EMAIL_SENT_DAY";
const DAILY_SENT_COUNT_PROPERTY = "CORNESTONE_EMAIL_SENT_COUNT";
const DAILY_DEMO_SEND_LIMIT = 80; // Keep below the current consumer Gmail quota.
const RECIPIENT_HOURLY_LIMIT = 5;
const MAX_REQUEST_CHARS = 30000;
const ALLOWED_SUBJECTS = new Set([
  "Verify your CORNESTONE account",
  "Reset your CORNESTONE password",
  "Your CORNESTONE account is approved",
  "Update on your CORNESTONE account request",
  "CORNESTONE email delivery test",
]);

function jsonOutput(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  // Health/info only: sending is available exclusively through authenticated POST.
  return jsonOutput({ service: "CORNESTONE email bridge", status: "ready" });
}

function doPost(e) {
  try {
    const raw = e && e.postData && typeof e.postData.contents === "string" ? e.postData.contents : "";
    if (!raw || raw.length > MAX_REQUEST_CHARS) return jsonOutput({ ok: false, error: "INVALID_REQUEST" });

    let payload;
    try {
      payload = JSON.parse(raw);
    } catch (_) {
      return jsonOutput({ ok: false, error: "INVALID_JSON" });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return jsonOutput({ ok: false, error: "INVALID_REQUEST" });
    }

    const expectedSecret = String(PropertiesService.getScriptProperties().getProperty(SECRET_PROPERTY) || "");
    const suppliedSecret = String(payload.secret || "");
    if (expectedSecret.length < 40 || !constantTimeEquals(expectedSecret, suppliedSecret)) {
      return jsonOutput({ ok: false, error: "UNAUTHORIZED" });
    }

    const to = String(payload.to || "").trim();
    const subject = String(payload.subject || "");
    const textBody = String(payload.text || "");
    const htmlBody = String(payload.html || "");
    if (to.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) {
      return jsonOutput({ ok: false, error: "INVALID_RECIPIENT" });
    }
    if (!ALLOWED_SUBJECTS.has(subject) || /[\r\n]/.test(subject)) {
      return jsonOutput({ ok: false, error: "SUBJECT_NOT_ALLOWED" });
    }
    if (!textBody || textBody.length > 12000 || htmlBody.length > 18000) {
      return jsonOutput({ ok: false, error: "INVALID_MESSAGE_BODY" });
    }

    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) return jsonOutput({ ok: false, error: "BUSY" });
    try {
      const remainingQuota = MailApp.getRemainingDailyQuota();
      if (remainingQuota < 1) return jsonOutput({ ok: false, error: "GOOGLE_DAILY_QUOTA_EXHAUSTED" });

      const properties = PropertiesService.getScriptProperties();
      const today = Utilities.formatDate(new Date(), "UTC", "yyyy-MM-dd");
      const storedDay = properties.getProperty(DAILY_SENT_DAY_PROPERTY) || "";
      const sentToday = storedDay === today
        ? Number(properties.getProperty(DAILY_SENT_COUNT_PROPERTY) || 0)
        : 0;
      if (sentToday >= DAILY_DEMO_SEND_LIMIT) {
        return jsonOutput({ ok: false, error: "DEMO_DAILY_LIMIT_REACHED" });
      }

      const recipientCache = CacheService.getScriptCache();
      const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, to.toLowerCase());
      const recipientKey = "recipient_" + Utilities.base64EncodeWebSafe(digest).replace(/=+$/g, "").slice(0, 24);
      const recipientCount = Number(recipientCache.get(recipientKey) || 0);
      if (recipientCount >= RECIPIENT_HOURLY_LIMIT) {
        return jsonOutput({ ok: false, error: "RECIPIENT_HOURLY_LIMIT_REACHED" });
      }

      MailApp.sendEmail({
        to: to,
        subject: subject,
        body: textBody,
        htmlBody: htmlBody || undefined,
        name: "CORNESTONE Co.LTD.",
      });

      properties.setProperties({
        [DAILY_SENT_DAY_PROPERTY]: today,
        [DAILY_SENT_COUNT_PROPERTY]: String(sentToday + 1),
      });
      recipientCache.put(recipientKey, String(recipientCount + 1), 3600);
      return jsonOutput({ ok: true, sent: true });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    // Don't return internal exception text, secrets, message content, or recipient details.
    console.error("CORNESTONE email bridge failed: " + String(error && error.name || "UNKNOWN_ERROR"));
    return jsonOutput({ ok: false, error: "SEND_FAILED" });
  }
}

function constantTimeEquals(expected, supplied) {
  const left = String(expected || "");
  const right = String(supplied || "");
  let mismatch = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    mismatch |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return mismatch === 0 && left.length > 0;
}

/** Run this once from the Apps Script editor to trigger MailApp authorization. */
function authorizeEmailService() {
  const remaining = MailApp.getRemainingDailyQuota();
  Logger.log("Mail service authorized. Remaining recipient quota: " + remaining);
}
