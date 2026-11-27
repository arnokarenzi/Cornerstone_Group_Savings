const CORNESTONE_TOKEN_PROPERTY = "CORNESTONE_MAIL_TOKEN";
const CORNESTONE_SENDER_NAME = "CORNESTONE Co.LTD.";

/**
 * Public web-app endpoint called only by the CORNESTONE backend.
 * The shared token is held in Script Properties and sent in the HTTPS POST body.
 */
function doPost(e) {
  try {
    const body = e && e.postData && e.postData.contents;
    if (typeof body !== "string" || body.length > 60000) {
      return jsonResponse({ ok: false, error: "invalid_request" });
    }

    let payload;
    try {
      payload = JSON.parse(body);
    } catch (_error) {
      return jsonResponse({ ok: false, error: "invalid_json" });
    }

    const expectedToken = PropertiesService.getScriptProperties()
      .getProperty(CORNESTONE_TOKEN_PROPERTY);
    if (!expectedToken || !constantTimeEquals(String(payload.token || ""), expectedToken)) {
      return jsonResponse({ ok: false, error: "unauthorized" });
    }

    const to = String(payload.to || "").trim();
    const subject = String(payload.subject || "").trim();
    const textBody = String(payload.text || "");
    const htmlBody = String(payload.html || "");

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.length > 254) {
      return jsonResponse({ ok: false, error: "invalid_recipient" });
    }
    if (!subject || subject.length > 180) {
      return jsonResponse({ ok: false, error: "invalid_subject" });
    }
    if (!textBody || textBody.length > 20000 || htmlBody.length > 40000) {
      return jsonResponse({ ok: false, error: "invalid_message" });
    }

    if (MailApp.getRemainingDailyQuota() < 1) {
      return jsonResponse({ ok: false, error: "daily_quota_exhausted" });
    }

    MailApp.sendEmail({
      to: to,
      subject: subject,
      body: textBody,
      htmlBody: htmlBody || undefined,
      name: CORNESTONE_SENDER_NAME
    });

    return jsonResponse({ ok: true });
  } catch (_error) {
    // Do not return internal exception details to the public endpoint.
    console.error("CORNESTONE email delivery failed.");
    return jsonResponse({ ok: false, error: "delivery_failed" });
  }
}

/** Run once from the Apps Script editor to authorize MailApp. */
function authorizeMailService() {
  const remaining = MailApp.getRemainingDailyQuota();
  console.log("Mail service authorized. Remaining recipients today: " + remaining);
}

function constantTimeEquals(left, right) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

function jsonResponse(value) {
  return ContentService
    .createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}
