"use strict";

require("dotenv").config();
const { sendTestEmail, assertEmailProviderConfiguration } = require("../services/emailService");

async function main() {
  const to = String(process.argv[2] || process.env.EMAIL_TEST_TO || "").trim();
  const config = assertEmailProviderConfiguration(process.env);
  if (!["resend", "apps_script"].includes(config.provider)) {
    throw new Error("A live test requires EMAIL_PROVIDER=apps_script or EMAIL_PROVIDER=resend. Console mode only prints messages locally.");
  }
  if (!to) throw new Error("Provide a test recipient: npm run email:test -- recipient@example.com");

  const result = await sendTestEmail({ to });
  const providerName = result.mode === "apps_script" ? "Google Apps Script" : "Resend";
  console.log(`PASS: ${providerName} accepted the CORNESTONE test email request.`);
  console.log(`Recipient: ${to}`);
  if (result.messageId) console.log(`Provider message ID: ${result.messageId}`);
  console.log("Check the recipient inbox and spam folder. For Google Apps Script, also inspect the Apps Script Executions page if delivery fails.");
}

main().catch((error) => {
  console.error(`Email delivery test FAILED: ${error.code || error.message}`);
  process.exitCode = 1;
});
