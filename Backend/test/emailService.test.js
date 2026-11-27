const test = require("node:test");
const assert = require("node:assert/strict");
const {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendApprovalEmail,
  sendPendingMemberReviewEmail,
  sendTestEmail,
  assertEmailProviderConfiguration,
} = require("../services/emailService");

const ENV_KEYS = ["NODE_ENV", "EMAIL_PROVIDER", "RESEND_API_KEY", "EMAIL_FROM", "APPS_SCRIPT_URL", "APPS_SCRIPT_TOKEN", "PUBLIC_APP_URL"];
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
  APPS_SCRIPT_URL: "https://script.google.com/macros/s/AKfycbxCornestoneTestDeployment123/exec",
  APPS_SCRIPT_TOKEN: "cornestone-apps-script-test-token-0123456789-abcdef",
  PUBLIC_APP_URL: "https://members.cornestone.rw",
};

test("Apps Script configuration is accepted for hosted delivery without a Resend sender address", () => {
  const config = assertEmailProviderConfiguration(appsScriptEnv, { production: true });
  assert.equal(config.provider, "apps_script");
  assert.equal(config.endpoint, appsScriptEnv.APPS_SCRIPT_URL);
  assert.equal(config.token, appsScriptEnv.APPS_SCRIPT_TOKEN);
});

test("Apps Script configuration rejects non-Google endpoints and short secrets", () => {
  assert.throws(
    () => assertEmailProviderConfiguration({ ...appsScriptEnv, APPS_SCRIPT_URL: "https://example.com/exec" }, { production: true }),
    /Google Apps Script/i,
  );
  assert.throws(
    () => assertEmailProviderConfiguration({ ...appsScriptEnv, APPS_SCRIPT_TOKEN: "short" }, { production: true }),
    /at least 32 characters/i,
  );
});

test("verification, reset and approval emails are delivered through Apps Script", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  const requests = [];
  try {
    setEnvironment(appsScriptEnv);
    global.fetch = async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    };

    await sendVerificationEmail({ to: "member@example.net", fullName: "A Member", token: "verify123" });
    await sendPasswordResetEmail({ to: "member@example.net", fullName: "A Member", token: "reset123" });
    await sendApprovalEmail({ to: "member@example.net", fullName: "A Member", approved: true });

    assert.equal(requests.length, 3);
    for (const request of requests) {
      assert.equal(request.url, appsScriptEnv.APPS_SCRIPT_URL);
      assert.equal(request.options.method, "POST");
      assert.equal(request.options.redirect, "manual");
      assert.equal(request.body.token, appsScriptEnv.APPS_SCRIPT_TOKEN);
      assert.equal(request.body.to, "member@example.net");
    }
    assert.match(requests[0].body.text, /verify-email\?token=verify123/);
    assert.match(requests[1].body.text, /reset-password\?token=reset123/);
    assert.equal(requests[2].body.subject, "Your CORNESTONE account is approved");
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("Apps Script follows the ContentService response redirect with a GET", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  const calls = [];
  try {
    setEnvironment(appsScriptEnv);
    global.fetch = async (url, options) => {
      calls.push({ url: String(url), options });
      if (calls.length === 1) {
        return {
          ok: false,
          status: 302,
          headers: { get: (name) => name.toLowerCase() === "location"
            ? "https://script.googleusercontent.com/macros/echo?user_content_key=test-response-key"
            : null },
          body: { cancel: async () => {} },
          text: async () => "",
        };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => JSON.stringify({ ok: true }),
      };
    };

    const result = await sendTestEmail({ to: "recipient@example.net" });
    assert.equal(result.mode, "apps_script");
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, appsScriptEnv.APPS_SCRIPT_URL);
    assert.equal(calls[0].options.method, "POST");
    assert.equal(calls[0].options.redirect, "manual");
    assert.equal(calls[1].url, "https://script.googleusercontent.com/macros/echo?user_content_key=test-response-key");
    assert.equal(calls[1].options.method, "GET");
    assert.equal(calls[1].options.redirect, "manual");
    assert.equal(calls[1].options.body, undefined);
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("Apps Script refuses to follow a response redirect to a non-Google host", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  let calls = 0;
  try {
    setEnvironment(appsScriptEnv);
    global.fetch = async () => {
      calls += 1;
      return {
        ok: false,
        status: 302,
        headers: { get: () => "https://attacker.example/collect" },
        body: { cancel: async () => {} },
        text: async () => "",
      };
    };

    await assert.rejects(
      sendTestEmail({ to: "recipient@example.net" }),
      (error) => error.code === "APPS_SCRIPT_INVALID_REDIRECT",
    );
    assert.equal(calls, 1);
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

test("Apps Script delivery errors do not expose the shared token", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  try {
    setEnvironment(appsScriptEnv);
    global.fetch = async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: false, error: "daily_quota_exhausted" }),
    });
    await assert.rejects(
      sendTestEmail({ to: "recipient@example.net" }),
      (error) => {
        assert.equal(error.code, "APPS_SCRIPT_DAILY_QUOTA_EXHAUSTED");
        assert.doesNotMatch(error.message, new RegExp(appsScriptEnv.APPS_SCRIPT_TOKEN));
        return true;
      },
    );
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});


test("pending member review email includes applicant details and the authenticated review instructions", async () => {
  const savedEnv = saveEnvironment();
  const originalFetch = global.fetch;
  let request;
  try {
    setEnvironment(appsScriptEnv);
    global.fetch = async (_url, options) => {
      request = JSON.parse(options.body);
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) };
    };

    const result = await sendPendingMemberReviewEmail({
      to: "admin@example.net",
      reviewerName: "Admin One",
      applicantName: "New Member",
      applicantEmail: "new@example.net",
    });

    assert.equal(result.mode, "apps_script");
    assert.equal(request.to, "admin@example.net");
    assert.match(request.subject, /verified member awaiting approval/i);
    assert.match(request.text, /New Member/);
    assert.match(request.text, /new@example.net/);
    assert.match(request.text, /Member Management > Member Registrations & Approvals/);
    assert.match(request.html, /https:\/\/members\.cornestone\.rw/);
    assert.doesNotMatch(request.text, /token=/i);
  } finally {
    global.fetch = originalFetch;
    restoreEnvironment(savedEnv);
  }
});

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
