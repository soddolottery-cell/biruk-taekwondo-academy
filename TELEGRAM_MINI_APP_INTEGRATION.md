# Telegram Mini App — Premium student portal

## Frontend

`student-mini-app/index.html` is the premium, mobile-first student Mini App. It uses a dark navy / brushed-gold academy visual system, large touch targets, compact student overview cards, belt journey, and five simple sections: Home, Profile, Fees, Belt, and Exams. It respects Telegram's safe area, reduced-motion preference, and Telegram Web App lifecycle.

The UI has no Student ID or PIN form. It does not provide browser sign-in and fails closed if it is not opened in Telegram or if Telegram authentication fails. It displays real academy records only; it does not generate demo student data.

## Verified existing Cloudflare integration

The deployed Worker `biruk-taekwondo-api` already implements the necessary Telegram authentication and student data endpoints:

1. `POST /student/auth/telegram` accepts the exact `Telegram.WebApp.initData` string.
   - The Worker verifies Telegram's HMAC signature with the existing `TELEGRAM_BOT_TOKEN` secret.
   - It checks the auth date.
   - It looks up the verified Telegram user ID in the existing Firestore `telegramLinks/{telegramUserId}` collection.
   - It confirms the linked student exists and is active.
   - It returns a short-lived student bearer token and basic student identity.
2. `GET /student/me` accepts that bearer token and returns the student's own profile, fee status, payment history, payment accounts, published exam results and notifications.
3. The frontend now calls these existing endpoints; it does not call a newly invented `/telegram/miniapp/session` endpoint.

The current bot already supports `/portal` and sends a Telegram Web App button to:

`https://biruk-taekwondo-api.biruktesfa8181.workers.dev/portal`

The current Worker route `GET /portal` still serves the older student portal HTML. The new GitHub frontend is not live at that URL yet. To complete the Telegram-native rollout, the Worker route must be updated to serve the new premium HTML (or the bot's existing web_app URL must be pointed to an HTTPS deployment of this frontend). Do not tell students to use the GitHub source URL as a production portal.

## Student account linking

The academy's existing bot registration flow and `telegramLinks` Firestore mapping remain authoritative. A Telegram account without a verified link receives an access-denied response. Do not automatically link by user-supplied student ID, name, or phone number. Use the existing secure bot linking flow or staff-assisted process.

## Bot token and identity

The Telegram bot token is already stored in Cloudflare as a secret. Never fetch, print, commit, or expose its value. It is not necessary to put the token in frontend code. The bot's public @username was not present in the conversation history; it is also not required to use the existing Worker `/portal` URL and menu button.

## Deployment checklist

- Keep all changes on `feature/telegram-mini-app` until reviewed.
- Keep the existing staff/admin login, Firebase roles, Firestore data, payments, Telegram registration, webhook, and scheduled jobs unchanged.
- When updating the Worker, preserve every existing binding, secret binding, route, compatibility setting, cron trigger and security control.
- Test the Mini App from a real Telegram chat: linked active student, unlinked Telegram account, inactive student, stale/invalid initData, and data isolation.
- Verify fee status, payment history, published exams and notifications against the authenticated `/student/me` response.
- Do not deploy a production Worker change until the new version has been reviewed and regression-tested.
- Never commit the Telegram bot token, Firebase service-account JSON, API keys, or student private data.
