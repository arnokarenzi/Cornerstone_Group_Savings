"use strict";

const RESEND_EMAILS_ENDPOINT = "https://api.resend.com/emails";
const EMAIL_API_TIMEOUT_MS = 15000;
const APPS_SCRIPT_TIMEOUT_MS = 45000;
const APPS_SCRIPT_RESPONSE_HOST = "script.googleusercontent.com";

function getAppUrl(pathname, token) {
  const base = String(process.env.PUBLIC_APP_URL || "http://localhost:5173").replace(/\/+$/, "");
  const url = new URL(pathname, `${base}/`);
  url.searchParams.set("token", token);
  return url.toString();
}

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function selectedEmailProvider(env = process.env) {
  const requested = String(env.EMAIL_PROVIDER || "").trim().toLowerCase();
  if (requested) return requested;
  return String(env.RESEND_API_KEY || "").trim() ? "resend" : "console";
}

function validateEmailFrom(value) {
  const from = String(value || "").trim();
  const angleAddress = from.match(/<\s*([^<>]+)\s*>/);
  const address = (angleAddress ? angleAddress[1] : from).trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) {
    throw new Error("EMAIL_FROM must contain a valid sender email address.");
  }
  if (/example\.com|\.example(?:$|\s)/i.test(address)) {
    throw new Error("EMAIL_FROM must use a real sender domain, not an example domain.");
  }
  return from;
}

function validateAppsScriptUrl(value) {
  const raw = String(value || "").trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("APPS_SCRIPT_URL must be the deployed HTTPS Google Apps Script /exec URL.");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "script.google.com" ||
    !/^\/macros\/s\/[^/]+\/exec$/.test(url.pathname) ||
    url.username || url.password || url.search || url.hash
  ) {
    throw new Error("APPS_SCRIPT_URL must be a valid HTTPS Google Apps Script deployment URL in the form https://script.google.com/macros/s/.../exec, without query parameters.");
  }
  return url.toString();
}

function validateAppsScriptToken(value) {
  const token = String(value || "").trim();
  if (token.length < 32 || /(replace.?with|your.?token|example|placeholder|change.?me)/i.test(token)) {
    throw new Error("APPS_SCRIPT_TOKEN must be a real secret containing at least 32 characters.");
  }
  return token;
}

function assertEmailProviderConfiguration(env = process.env, options = {}) {
  const production = options.production ?? String(env.NODE_ENV || "").toLowerCase() === "production";
  const provider = selectedEmailProvider(env);
  if (production && !["resend", "apps_script"].includes(provider)) {
    throw new Error("EMAIL_PROVIDER must be set to 'resend' or 'apps_script' in production; console email delivery is development-only.");
  }
  if (provider === "console") {
    if (production) throw new Error("Console email delivery is not permitted in production.");
    return { provider: "console", from: null };
  }
  if (provider === "apps_script") {
    return {
      provider,
      endpoint: validateAppsScriptUrl(env.APPS_SCRIPT_URL),
      token: validateAppsScriptToken(env.APPS_SCRIPT_TOKEN),
      from: null,
    };
  }
  if (provider !== "resend") {
    throw new Error("Unsupported EMAIL_PROVIDER. Use 'resend' or 'apps_script' for hosted delivery, or 'console' for local development.");
  }
  if (!String(env.RESEND_API_KEY || "").trim()) {
    throw new Error("RESEND_API_KEY is required when EMAIL_PROVIDER=resend.");
  }
  const from = validateEmailFrom(env.EMAIL_FROM);
  const angleAddress = from.match(/<\s*([^<>]+)\s*>/);
  const senderAddress = (angleAddress ? angleAddress[1] : from).trim();
  if (production && /@resend\.dev$/i.test(senderAddress)) {
    throw new Error("Production EMAIL_FROM must use your own verified sender domain, not the Resend testing sender.");
  }
  return { provider, from };
}

async function sendViaAppsScript({ to, subject, text, html }, config) {
  if (typeof fetch !== "function") {
    const error = new Error("Node.js fetch is unavailable. Run this backend with Node.js 20 or newer.");
    error.code = "EMAIL_FETCH_UNAVAILABLE";
    throw error;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), APPS_SCRIPT_TIMEOUT_MS);
  let response;
  let body;

  try {
    // Apps Script ContentService returns a 302 to a one-time
    // script.googleusercontent.com URL. Follow it explicitly so we can
    // distinguish the email POST from the response-body GET. Never retry
    // the POST: the email may already have been sent.
    response = await fetch(config.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ token: config.token, to, subject, text, html }),
      redirect: "manual",
      signal: controller.signal,
    });

    if ([301, 302, 303].includes(response.status)) {
      const location = response.headers?.get?.("location");
      if (!location) {
        const error = new Error("Google Apps Script redirected without a response location.");
        error.code = "APPS_SCRIPT_INVALID_REDIRECT";
        throw error;
      }

      let target;
      try {
        target = new URL(location, config.endpoint);
      } catch {
        const error = new Error("Google Apps Script returned an invalid response redirect.");
        error.code = "APPS_SCRIPT_INVALID_REDIRECT";
        throw error;
      }

      // Only follow Google's documented ContentService response host.
      // Do not log the URL: it contains a temporary response key.
      if (
        target.protocol !== "https:" ||
        target.hostname !== APPS_SCRIPT_RESPONSE_HOST ||
        target.username ||
        target.password
      ) {
        const error = new Error("Google Apps Script returned an unexpected response redirect host.");
        error.code = "APPS_SCRIPT_INVALID_REDIRECT";
        throw error;
      }

      await response.body?.cancel?.();

      response = await fetch(target.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        redirect: "manual",
        signal: controller.signal,
      });

      // The documented response endpoint should return the JSON body directly.
      // Never follow an unexpected second redirect to an arbitrary host.
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const error = new Error("Google Apps Script response endpoint redirected unexpectedly.");
        error.code = "APPS_SCRIPT_INVALID_REDIRECT";
        throw error;
      }
    } else if ([307, 308].includes(response.status)) {
      // Do not replay the email POST on a method-preserving redirect: this
      // could cause duplicate email delivery.
      const error = new Error("Google Apps Script returned an unsupported method-preserving redirect.");
      error.code = "APPS_SCRIPT_INVALID_REDIRECT";
      throw error;
    }

    body = await response.text();
  } catch (cause) {
    if (cause?.code && String(cause.code).startsWith("APPS_SCRIPT_")) {
      throw cause;
    }

    const error = new Error(cause?.name === "AbortError"
      ? "Google Apps Script email request timed out. Check Apps Script Executions before retrying; the email may already have been sent."
      : "Could not complete the Google Apps Script request or retrieve its response. Check Apps Script Executions and the recipient inbox before retrying; the email may already have been sent.");
    error.code = cause?.name === "AbortError" ? "APPS_SCRIPT_TIMEOUT" : "APPS_SCRIPT_NETWORK_ERROR";
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  let result;
  try {
    result = JSON.parse(body);
  } catch {
    const error = new Error("Google Apps Script returned an invalid response. Check that the web app is deployed for anonymous access.");
    error.code = "APPS_SCRIPT_INVALID_RESPONSE";
    throw error;
  }

  if (!response.ok || !result || result.ok !== true) {
    const rawCode = String(result?.error || "DELIVERY_FAILED");
    const safeCode = /^[a-zA-Z0-9_.-]{1,60}$/.test(rawCode) ? rawCode : "DELIVERY_FAILED";
    const error = new Error(`Google Apps Script did not accept the email request (${safeCode}). Check Apps Script Executions and email quota.`);
    error.code = `APPS_SCRIPT_${safeCode.toUpperCase()}`;
    throw error;
  }

  return { mode: "apps_script" };
}

async function sendMessage({ to, subject, text, html }) {
  const config = assertEmailProviderConfiguration(process.env);

  // Keep local development usable without a provider account. Action links are
  // logged only in development; production config validation rejects console mode.
  if (config.provider === "console") {
    console.warn(`[development-email-only] To: ${to}\nSubject: ${subject}\n${text}`);
    return { mode: "console" };
  }

  if (config.provider === "apps_script") {
    return sendViaAppsScript({ to, subject, text, html }, config);
  }

  if (typeof fetch !== "function") {
    const error = new Error("Node.js fetch is unavailable. Run this backend with Node.js 20 or newer.");
    error.code = "EMAIL_FETCH_UNAVAILABLE";
    throw error;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), EMAIL_API_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(RESEND_EMAILS_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${String(process.env.RESEND_API_KEY).trim()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: config.from,
        to: [to],
        subject,
        text,
        html,
      }),
      signal: controller.signal,
    });
  } catch (cause) {
    const error = new Error(cause?.name === "AbortError"
      ? "Transactional email API request timed out."
      : "Could not reach the transactional email API over HTTPS.");
    error.code = cause?.name === "AbortError" ? "EMAIL_API_TIMEOUT" : (cause?.code || "EMAIL_API_NETWORK_ERROR");
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  let result = {};
  try {
    const payload = await response.json();
    if (payload && typeof payload === "object") result = payload;
  } catch {
    // A non-JSON provider response is handled using status alone below.
  }

  if (!response.ok) {
    const rawCode = String(result.name || result.code || "EMAIL_API_ERROR");
    const safeCode = /^[a-zA-Z0-9_.-]{1,80}$/.test(rawCode) ? rawCode : "EMAIL_API_ERROR";
    const error = new Error(`Transactional email API returned HTTP ${response.status} (${safeCode}). Check the Resend API key, sender-domain verification, and provider limits.`);
    error.code = `RESEND_HTTP_${response.status}`;
    throw error;
  }

  return { mode: "resend", messageId: typeof result.id === "string" ? result.id : undefined };
}

async function sendVerificationEmail({ to, fullName, token }) {
  const link = getAppUrl("/verify-email", token);
  const name = String(fullName || "member");
  const text = `Hello ${name},\n\nPlease verify your email address for your CORNESTONE Co.LTD. account by opening this link:\n${link}\n\nThis link expires in 24 hours. After verification, a committee member must approve your account before you can sign in. If you did not request this account, you can ignore this email.\n`;
  const html = `<p>Hello ${escapeHtml(name)},</p><p>Please verify your email address for your CORNESTONE Co.LTD. account.</p><p><a href="${escapeHtml(link)}">Verify email address</a></p><p>This link expires in 24 hours. After verification, a committee member must approve your account before you can sign in.</p><p>If you did not request this account, you can ignore this email.</p>`;
  return sendMessage({ to, subject: "Verify your CORNESTONE account", text, html });
}

async function sendPasswordResetEmail({ to, fullName, token }) {
  const link = getAppUrl("/reset-password", token);
  const name = String(fullName || "member");
  const text = `Hello ${name},\n\nA password reset was requested for your CORNESTONE Co.LTD. account. Set a new password using this link:\n${link}\n\nThis link expires in 30 minutes and can only be used once. If you did not request a reset, you can ignore this email.\n`;
  const html = `<p>Hello ${escapeHtml(name)},</p><p>A password reset was requested for your CORNESTONE Co.LTD. account.</p><p><a href="${escapeHtml(link)}">Choose a new password</a></p><p>This link expires in 30 minutes and can only be used once. If you did not request a reset, you can ignore this email.</p>`;
  return sendMessage({ to, subject: "Reset your CORNESTONE password", text, html });
}

async function sendApprovalEmail({ to, fullName, approved }) {
  const name = String(fullName || "member");
  const subject = approved ? "Your CORNESTONE account is approved" : "Update on your CORNESTONE account request";
  const text = approved
    ? `Hello ${name},\n\nYour CORNESTONE Co.LTD. account has been approved. You can now sign in using your verified email address and the password you created.\n`
    : `Hello ${name},\n\nThe committee has not approved your CORNESTONE Co.LTD. account request. Please contact company leadership if you need clarification.\n`;
  const html = approved
    ? `<p>Hello ${escapeHtml(name)},</p><p>Your CORNESTONE Co.LTD. account has been approved. You can now sign in using your verified email address and the password you created.</p>`
    : `<p>Hello ${escapeHtml(name)},</p><p>The committee has not approved your CORNESTONE Co.LTD. account request. Please contact company leadership if you need clarification.</p>`;
  return sendMessage({ to, subject, text, html });
}


async function sendPendingMemberReviewEmail({ to, reviewerName, applicantName, applicantEmail }) {
  const recipient = String(to || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) || recipient.length > 254) {
    throw new Error("A valid committee notification recipient is required.");
  }

  const name = String(applicantName || "A new applicant").trim();
  const email = String(applicantEmail || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error("A valid applicant email address is required for the notification.");
  }

  const reviewer = String(reviewerName || "CORNESTONE leadership").trim();
  const base = String(process.env.PUBLIC_APP_URL || "http://localhost:5173").replace(/\/+$/, "");
  const appUrl = new URL("/", `${base}/`).toString();
  const subject = "CORNESTONE: New verified member awaiting approval";
  const text = `Hello ${reviewer},\n\nA new CORNESTONE member has verified their email address and is waiting for committee approval.\n\nApplicant: ${name}\nEmail: ${email}\n\nPlease sign in to CORNESTONE at ${appUrl} and open Member Management > Member Registrations & Approvals to review the application.\n\nThe account remains pending. Approval must be completed by an authorized, signed-in committee member. This notification does not approve the account.\n`;
  const html = `<p>Hello ${escapeHtml(reviewer)},</p><p>A new CORNESTONE member has verified their email address and is waiting for committee approval.</p><p><strong>Applicant:</strong> ${escapeHtml(name)}<br><strong>Email:</strong> ${escapeHtml(email)}</p><p><a href="${escapeHtml(appUrl)}">Open CORNESTONE</a>, sign in, and open <strong>Member Management &gt; Member Registrations &amp; Approvals</strong> to review the application.</p><p>The account remains pending. Approval must be completed by an authorized, signed-in committee member. This notification does not approve the account.</p>`;
  return sendMessage({ to: recipient, subject, text, html });
}

async function sendTestEmail({ to }) {
  const recipient = String(to || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) || recipient.length > 254) {
    throw new Error("Provide a valid recipient email address for the test message.");
  }
  const text = "This is a test message from the CORNESTONE Co.LTD. transactional-email API configuration. No financial action has been taken.";
  const html = "<p>This is a test message from the CORNESTONE Co.LTD. transactional-email API configuration.</p><p>No financial action has been taken.</p>";
  return sendMessage({ to: recipient, subject: "CORNESTONE email delivery test", text, html });
}

module.exports = {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendApprovalEmail,
  sendPendingMemberReviewEmail,
  sendTestEmail,
  assertEmailProviderConfiguration,
  selectedEmailProvider,
};
