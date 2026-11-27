# CORNESTONE Google Apps Script email setup

This integration lets the Node.js backend send account-verification, password-reset, committee-approval and test emails through the Google account that owns the Apps Script deployment.

## 1. Create the Apps Script project

1. Open https://script.google.com/ and create a new standalone project named `CORNESTONE Email Service`.
2. Replace the editor contents with `GoogleAppsScript/Code.gs` from this project.
3. Save the project.

## 2. Generate and store the shared secret

Generate a unique secret on your computer:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Copy the generated 96-character value. Do not put it in source code, GitHub, a URL, or the frontend.

In Apps Script, open **Project Settings → Script Properties → Add script property** and add:

- Property: `CORNESTONE_MAIL_TOKEN`
- Value: the generated secret

Save the property.

## 3. Authorize email sending

In the Apps Script editor, select `authorizeMailService` and click **Run**. Review Google's authorization prompt and allow the mail-sending permission for the Google account that will own the deployment. This uses `MailApp`, which can send mail but cannot read the Gmail inbox.

## 4. Deploy as a web app

1. Click **Deploy → New deployment**.
2. Select **Web app**.
3. Description: `CORNESTONE transactional email`.
4. Execute as: **Me** (the deploying account).
5. Who has access: allow **Anyone**, including unauthenticated/anonymous requests. The backend authenticates each request using the shared token.
6. Deploy and copy the URL ending in `/exec`.

The URL should look like:

```text
https://script.google.com/macros/s/DEPLOYMENT_ID/exec
```

Do not use the `/dev` test URL. If your Google account or Workspace administrator does not permit anonymous web-app access, stop here; a deployment that requires a Google sign-in cannot be called by Render's server-to-server request without Google OAuth.

## 5. Apply the backend integration patch

Extract the supplied integration patch into the root of the CORNESTONE repository, preserving the `Backend/` and `GoogleAppsScript/` folders. Review the changed files, then run:

```bash
cd Backend
npm test
npm run check:syntax
```

The patch keeps the existing Resend and development-console providers. It adds `apps_script` as another supported provider and updates the production validator and preflight messages.

## 6. Configure the local backend for a live email test

In `Backend/.env`, set:

```dotenv
EMAIL_PROVIDER=apps_script
APPS_SCRIPT_URL=https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec
APPS_SCRIPT_TOKEN=YOUR_96_CHARACTER_SECRET
PUBLIC_APP_URL=http://localhost:5173
```

Use the exact `/exec` URL and the same secret stored in Apps Script Script Properties. Do not include quotes around dotenv values unless required by the value. Keep the token out of Git.

Then send a test email to your own address:

```bash
npm run email:test -- your-email@example.com
```

A successful API response means Apps Script accepted and executed the send request. Check the actual inbox and spam folder, and also check **Apps Script → Executions**. Do not treat the HTTP response alone as proof of inbox delivery.

## 7. Production Render variables later

When deploying the backend to Render, set the same provider values as Render environment variables:

```text
EMAIL_PROVIDER=apps_script
APPS_SCRIPT_URL=https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec
APPS_SCRIPT_TOKEN=YOUR_96_CHARACTER_SECRET
PUBLIC_APP_URL=https://YOUR_PAGES_PROJECT.pages.dev
```

The token must be configured only on the backend. Never add it to `VITE_*` variables or Cloudflare Pages build variables.

## Important limitations

- Apps Script sends mail as the Google account that owns the deployment. `CORNESTONE Co.LTD.` is the display name; it does not create a verified `no-reply@` sender domain.
- Google's published Apps Script quota currently lists 100 email recipients per day for consumer accounts and 1,500 for Google Workspace accounts. These are recipient quotas, reset 24 hours after the first request, and may change. Check the live quota before testing at scale: https://developers.google.com/apps-script/guides/services/quotas
- This is suitable for a small friends-only test, not a high-volume or business-critical email service.
- If a request fails, inspect Apps Script **Executions**. Do not expose the token or detailed execution errors to users.
