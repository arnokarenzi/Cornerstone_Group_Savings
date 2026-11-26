const test = require("node:test");
const assert = require("node:assert/strict");
const {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendApprovalEmail,
  sendTestEmail,
  assertEmailProviderConfiguration,
} = require("../services/emailService");

const ENV_KEYS = ["NODE_ENV", "EMAIL_PROVIDER", "RESEND_API_KEY", "EMAIL_FROM", "GOOGLE_APPS_SCRIPT_URL", "GOOGLE_APPS_SCRIPT_SECRET", "PUBLIC_APP_URL"];
function saveEnvironment() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}
function restoreEnvironment(saved) {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}
function setEnvironment(overrides = {}) {
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, overrides);
}
const resendEnv = {
  NODE_ENV: "production",
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "re_test_secret_key_not_real",
  EMAIL_FROM: "CORNESTONE Co.LTD. <no-reply@cornestone.rw>",
  PUBLIC_APP_URL: "https://members.cornestone.rw",
};
const appsScriptEnv = {
  NODE_ENV: "production",
  EMAIL_PROVIDER: "apps_script",
  GOOGLE_APPS_SCRIPT_URL: "https://script.google.com/macros/s/AKfycbxTestDeployment/exec",
  GOOGLE_APPS_SCRIPT_SECRET: "c".repeat(64),
  PUBLIC_APP_URL: "https://cornestone-online-savings.pages.dev",
};

test("verification emails use the HTTPS Resend API with a bearer key and correctly composed message", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  let request;
  try {
    setEnvironment(resendEnv);
    global.fetch = async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return { ok: true, status: 200, json: async () => ({ id: "email_test_123" }) };
    };

    const result = await sendVerificationEmail({ to: "member@example.net", fullName: "A Member", token: "abc123" });
    assert.equal(result.mode, "resend");
    assert.equal(result.messageId, "email_test_123");
    assert.equal(request.url, "https://api.resend.com/emails");
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.headers.Authorization, `Bearer ${resendEnv.RESEND_API_KEY}`);
    assert.equal(request.body.from, resendEnv.EMAIL_FROM);
    assert.deepEqual(request.body.to, ["member@example.net"]);
    assert.match(request.body.text, /https:\/\/members\.cornestone\.rw\/verify-email\?token=abc123/);
    assert.match(request.body.html, /Verify email address/);
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("verification email uses the Google Apps Script HTTPS bridge without exposing the shared secret in headers", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  let request;
  try {
    setEnvironment(appsScriptEnv);
    global.fetch = async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return { ok: true, status: 200, json: async () => ({ ok: true, sent: true }) };
    };

    const result = await sendVerificationEmail({ to: "member@example.net", fullName: "A Member", token: "abc123" });
    assert.equal(result.mode, "apps_script");
    assert.equal(result.accepted, true);
    assert.equal(request.url, appsScriptEnv.GOOGLE_APPS_SCRIPT_URL);
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.headers["Content-Type"], "application/json");
    assert.equal(request.options.headers.Authorization, undefined);
    assert.equal(request.body.secret, appsScriptEnv.GOOGLE_APPS_SCRIPT_SECRET);
    assert.equal(request.body.to, "member@example.net");
    assert.equal(request.body.subject, "Verify your CORNESTONE account");
    assert.match(request.body.text, /https:\/\/cornestone-online-savings\.pages\.dev\/verify-email\?token=abc123/);
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("Google Apps Script application-level errors are detected even when HTTP status is 200", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  try {
    setEnvironment(appsScriptEnv);
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: false, error: "DEMO_DAILY_LIMIT_REACHED", details: "must not be exposed" }),
    });
    await assert.rejects(sendTestEmail({ to: "recipient@example.net" }), (error) => {
      assert.equal(error.code, "APPS_SCRIPT_DEMO_DAILY_LIMIT_REACHED");
      assert.match(error.message, /daily email quota/i);
      assert.doesNotMatch(error.message, /must not be exposed|c{20}/);
      return true;
    });
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("production Google Apps Script configuration requires a valid HTTPS URL and long secret", () => {
  const config = assertEmailProviderConfiguration(appsScriptEnv, { production: true });
  assert.equal(config.provider, "apps_script");
  assert.equal(config.endpoint, appsScriptEnv.GOOGLE_APPS_SCRIPT_URL);
  assert.throws(() => assertEmailProviderConfiguration({
    NODE_ENV: "production", EMAIL_PROVIDER: "apps_script",
    GOOGLE_APPS_SCRIPT_URL: "http://example.com", GOOGLE_APPS_SCRIPT_SECRET: "short",
  }, { production: true }), /GOOGLE_APPS_SCRIPT_URL/);
});

test("password reset and committee approval emails are sent by the configured API", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  const requests = [];
  try {
    setEnvironment(resendEnv);
    global.fetch = async (_url, options) => {
      requests.push(JSON.parse(options.body));
      return { ok: true, status: 200, json: async () => ({ id: `email_${requests.length}` }) };
    };

    await sendPasswordResetEmail({ to: "member@example.net", fullName: "Member", token: "reset-token" });
    await sendApprovalEmail({ to: "member@example.net", fullName: "Member", approved: true });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].subject, "Reset your CORNESTONE password");
    assert.match(requests[0].text, /expires in 30 minutes/);
    assert.equal(requests[1].subject, "Your CORNESTONE account is approved");
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("provider errors are surfaced without exposing the raw provider body or API key", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  try {
    setEnvironment(resendEnv);
    global.fetch = async () => ({
      ok: false,
      status: 422,
      json: async () => ({ name: "validation_error", message: "private provider diagnostics" }),
    });

    await assert.rejects(
      sendTestEmail({ to: "recipient@example.net" }),
      (error) => {
        assert.equal(error.code, "RESEND_HTTP_422");
        assert.match(error.message, /HTTP 422/);
        assert.doesNotMatch(error.message, /private provider diagnostics|re_test_secret_key/);
        return true;
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("production cannot fall back to console email delivery", () => {
  assert.throws(
    () => assertEmailProviderConfiguration({ NODE_ENV: "production", EMAIL_PROVIDER: "console" }),
    /console email delivery is development-only/i,
  );
});

test("local development can print action links in console mode when no email API is configured", async () => {
  const savedEnv = saveEnvironment();
  const originalWarn = console.warn;
  let logged = "";
  try {
    setEnvironment({ NODE_ENV: "development", EMAIL_PROVIDER: "console", PUBLIC_APP_URL: "http://localhost:5173" });
    console.warn = (message) => { logged = String(message); };
    const result = await sendApprovalEmail({ to: "member@example.net", fullName: "Member", approved: false });
    assert.equal(result.mode, "console");
    assert.match(logged, /development-email-only/);
    assert.match(logged, /not approved/i);
  } finally {
    console.warn = originalWarn;
    restoreEnvironment(savedEnv);
  }
});

test("live email test rejects malformed recipient addresses", async () => {
  const savedEnv = saveEnvironment();
  try {
    setEnvironment(resendEnv);
    await assert.rejects(sendTestEmail({ to: "not-an-email" }), /valid recipient email address/i);
  } finally {
    restoreEnvironment(savedEnv);
  }
});
