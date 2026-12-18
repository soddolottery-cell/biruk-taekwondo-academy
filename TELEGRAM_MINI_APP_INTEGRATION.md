# Telegram Mini App — Phase 3 implementation

## What is included

- `student-mini-app/index.html` is a mobile-first Telegram Web App shell.
- It uses Telegram's official Web App SDK and requires a Telegram launch context.
- It contains no Student ID/PIN form and does not provide browser-based student login.
- It fails closed when the API cannot authenticate the Telegram identity.
- It displays only student data returned by the academy API; it does not invent demo records.

## Current integration status

The frontend calls:

`POST https://biruk-taekwondo-api.biruktesfa8181.workers.dev/telegram/miniapp/session`

Request JSON:

```json
{ "initData": "<exact Telegram.WebApp.initData string>" }
```

Expected successful response:

```json
{
  "success": true,
  "student": {
    "name": "Student name",
    "studentId": "existing five-digit ID",
    "status": "ACTIVE",
    "currentBelt": "WHITE",
    "nextBelt": "YELLOW",
    "dateOfBirth": "YYYY-MM-DD",
    "gender": "..."
  },
  "fees": {
    "status": "PAID",
    "period": "billing period",
    "amountETB": 200,
    "lastPaymentDate": "..."
  },
  "exams": [],
  "notifications": []
}
```

This endpoint is an integration contract, not a claim that the production Worker already implements it. Until the Worker route is implemented and tested, the Mini App deliberately displays an error instead of showing fake data or allowing insecure access.

## Required Worker implementation before release

1. Accept only POST with JSON and a bounded body size.
2. Validate Telegram `initData` on the server using the bot token:
   - Parse the URL-encoded fields.
   - Remove `hash`, sort remaining key/value pairs by key and join them with newline characters to form Telegram's data-check string.
   - Derive the secret key with HMAC-SHA-256 using key `WebAppData` and message equal to the bot token.
   - Calculate HMAC-SHA-256 of the data-check string using that derived secret and compare the lowercase hex digest to Telegram's supplied hash using a constant-time comparison.
   - Require a valid, recent `auth_date` (recommended maximum age: five minutes) and reject malformed or duplicate fields.
   - Never accept a Telegram user ID, student ID, phone number or name supplied separately by the browser as proof of identity.
3. Use the verified Telegram user ID to look up the existing Telegram-to-student link created by the academy's current bot/account-linking flow. Reuse the actual existing Firestore mapping and field names; do not invent a second identity system.
4. Do not link a student solely because a phone number matches. If no existing verified link is found, return a clear “not linked” response and direct the student to the existing bot account-linking / staff-assisted process.
5. Confirm the linked student record exists and is active. Return only the minimum fields needed by the student's own dashboard.
6. Load fees, published exam results and notifications with the same student ownership checks. Never return another student's records or unpublished exam results.
7. Keep staff/admin endpoints and their Firebase authentication and role checks unchanged.
8. Add rate limiting for Telegram Mini App authentication and avoid logging raw `initData`, bot tokens, or private student information.
9. Add tests for invalid hash, stale auth_date, missing Telegram user, unlinked Telegram account, inactive student, valid student, and cross-student data isolation.

## Bot launch configuration

After the Mini App URL is deployed over HTTPS, configure the bot's menu button to open that URL as a Telegram Web App. This can be done with Telegram's `setChatMenuButton` Bot API method using a `web_app` button, or with an inline keyboard `web_app` button. Do not configure a normal URL button, because that opens an external browser.

The final URL must be the actual HTTPS GitHub Pages URL for this repository, including `/student-mini-app/`. Confirm the repository's Pages settings and custom domain before configuring the bot; do not guess the public URL.

## Deployment and safety

- This work is on branch `feature/telegram-mini-app`; `main` and the production Worker have not been changed by this frontend commit.
- Do not deploy the frontend until the repository Pages URL is confirmed.
- Do not deploy a Worker update until its full current source, bindings, secrets, and route behavior have been reviewed and regression-tested.
- Never commit the Telegram bot token, Firebase service-account JSON, API keys, or other secrets.
- Keep the existing staff login, Firestore data, student IDs, payment records and Telegram bot registration flow intact.
