# Telegram Mini App — Premium student portal

## Current deployment

- The premium student portal is now served by the existing Cloudflare Worker route:
  `https://biruk-taekwondo-api.biruktesfa8181.workers.dev/portal`
- The existing Telegram bot `/portal` command and Web App menu button already point to this same route, so the bot launch URL did not need to change.
- The deployed Worker script content was updated through Cloudflare's content-only endpoint, which does not replace Worker configuration/metadata.
- The active Worker deployment was verified in Cloudflare after the update.
- A pre-change source backup is stored at `backups/biruk-taekwondo-api-before-premium-portal-2026-12-18.js`.
- The updated deployed source is tracked at `cloudflare/worker.js`.

## Design

- Original academy identity: dark navy surfaces, warm gold accents, premium sports presentation.
- Mobile-first Telegram layout with safe-area spacing, accessible touch targets, reduced-motion support and compact bottom navigation.
- Student areas: Home, Profile, Fees, Belt Progress and Exams.
- No Student ID or PIN login form in the new student Mini App.
- Outside Telegram, the portal shows an instruction to open it from the academy bot instead of offering browser login.

## Verified existing authentication and data APIs

The existing Cloudflare Worker already implements the secure flow used by the new portal:

1. `POST /student/auth/telegram` accepts the exact `Telegram.WebApp.initData` string.
   - The Worker verifies Telegram's HMAC signature using the existing `TELEGRAM_BOT_TOKEN` secret.
   - It checks the authentication timestamp.
   - It looks up the verified Telegram user ID in Firestore `telegramLinks/{telegramUserId}`.
   - It confirms the linked student record exists and is active.
   - It returns a short-lived student bearer token.
2. `GET /student/me` uses that bearer token to return the student's own profile, Ethiopian-calendar fee status, payment history, published exam results and notifications.
3. The Mini App calls these existing endpoints. It does not depend on a newly invented `/telegram/miniapp/session` route.

The Telegram token remains a Cloudflare secret. It is not embedded in the frontend or committed as a value.

## Account linking and privacy

- Existing Telegram-to-student Firestore links remain authoritative.
- An unlinked Telegram account is denied access and must use the existing bot linking or staff-assisted process.
- The app never trusts a Student ID, phone number or name submitted by the browser as proof of identity.
- The dashboard loads only after Telegram identity verification and student bearer-token authorization.
- Existing staff/admin authentication, Firestore records, payment workflows, registration approval and webhook behavior were not intentionally changed.

## Verification still required on a real Telegram client

Cloudflare confirms the updated Worker deployment and the deployed source contains the premium portal and existing API calls. A real signed-in Telegram client session was not available during this deployment, so complete end-to-end student login has not yet been claimed as tested.

Test from the academy Telegram bot:
- Open the existing Student Portal Web App button; confirm it stays inside Telegram.
- Verify a linked, active student can see only their own record.
- Verify an unlinked Telegram account receives an access-denied message.
- Verify an inactive student cannot open the portal.
- Verify current fee status, payment history, published exam results and notifications.
- Confirm no Student ID/PIN form appears and the staff Admin Portal login remains unchanged.

## Source and release safety

- Work is tracked on `feature/telegram-mini-app` and reviewed in draft PR #2.
- `cloudflare/worker.js` is the deployed source snapshot; the backup file is the pre-change source.
- No bot token, Firebase service-account private key, API key value or student record was added to GitHub.
- The production Worker content was updated while preserving its existing Worker configuration/metadata. Its current deployment was confirmed in Cloudflare.
- Keep future Worker changes based on `cloudflare/worker.js`, preserve all bindings/secrets/routes/cron triggers, and test before the next release.
