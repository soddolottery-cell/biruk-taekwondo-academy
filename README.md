# Biruk Taekwondo Academy

A digital management platform for Biruk Taekwondo Academy, combining a student Telegram bot and Mini App, an academy Admin Portal, and a Cloudflare Worker / Firestore backend.

## Current platform

- **Student Telegram bot** — student registration, account linking, profile, fees and payment workflows, belt progress, notifications, and published examination results.
- **Student Mini App** — mobile student portal for academy information and self-service.
- **Admin Portal** — dashboard, student directory and profiles, fees and payments, examinations, belt progression, coach and training-group assignments, reports, staff roles, and settings.
- **Backend** — Cloudflare Worker with Firestore integration.

## Product principles

- Student-first, simple and mobile-friendly.
- Premium navy, white and restrained gold visual identity.
- Short labels, clear status indicators, and predictable navigation.
- Server-side authorization for all protected operations.
- Telegram Web App identity must be validated on the server.
- Keep student and payment records private.
- Preserve existing production data and integrations during upgrades.

## Upgrade scope

The platform is being upgraded in five phases:

1. System audit, security baseline, and design foundation.
2. Telegram bot and student registration.
3. Student Mini App redesign.
4. Admin Portal and academy operations.
5. Quality assurance, security, and production release.

See:
- [Staging release QA checklist](RELEASE_QA_CHECKLIST.md)
- [Five-phase upgrade plan](PROJECT_UPGRADE_PLAN.md)
- [Phase 1 system audit](SYSTEM_AUDIT.md)

## Scope guardrails

- Keep the existing Firebase / Firestore project and Cloudflare Worker integration.
- Preserve existing student IDs, payment history, staff roles, and Worker bindings.
- No destructive database migration without explicit approval.
- Do not change real student or payment records during development.
- No unnecessary features, public social feed, gamification, or unrelated modules.
- Treat a feature as complete only after source validation and practical end-to-end testing.

## Deployment

- Student/Admin website: GitHub Pages.
- API and Telegram webhook: Cloudflare Worker.
- Database: Firestore.

Do not commit API keys, service-account JSON, bot tokens, passwords, or other secrets.


## Development status

The current development branch includes live dashboard reporting, belt progression and audit history, coach/training-group assignments, improved API error handling, and a hardened staff login flow. The login page now handles network failures and unreadable/non-JSON API responses without exposing a raw JSON parser error; it stores the session token only after the academy access check succeeds.

### Cloudflare Worker release state

- **Version 203:** admin-only coach assignment and belt promotion/audit APIs.
- **Versions 204–209:** Telegram bot localization improvements, including language menus and prompts, student login/OTP and payment prompts, registration fields and review summaries, localized help and Student Portal launch, and language-aware payment approval/rejection notifications.
- **Production:** Worker version **199** was verified at 100% traffic during the 18 December 2026 review. Staged versions 203–209 have not been deployed.
- Cloudflare reports preview capability for the staged versions, but authenticated Telegram, Firestore, and browser end-to-end testing has not yet been completed. A preview flag is not treated as proof that a feature passed QA.

See the [release QA checklist](RELEASE_QA_CHECKLIST.md) for test cases and release gates. The draft pull request remains open and unmerged. No production deployment has been performed.
