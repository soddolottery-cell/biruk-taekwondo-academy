# Biruk Taekwondo Academy

A digital management platform for Biruk Taekwondo Academy, combining a student Telegram bot and Mini App, an academy Admin Portal, and a Cloudflare Worker / Firestore backend.

## Current platform

- **Student Telegram bot** — student registration, account linking, profile, fees and payment workflows, belt progress, notifications, and published examination results.
- **Student Mini App** — mobile student portal for academy information and self-service.
- **Admin Portal** — dashboard, student directory and profiles, fees and payments, examinations, staff roles, and settings.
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


## Premium Telegram Mini App

The student portal is served inside Telegram from the existing Worker route `/portal`. The premium navy-and-gold student interface uses the existing signed Telegram authentication flow and `GET /student/me`; students do not enter a Student ID or PIN to open the Mini App.

- Student UI: `student-mini-app/index.html`
- Deployed Worker source: `cloudflare/worker.js`
- Pre-change Worker backup: `backups/biruk-taekwondo-api-before-premium-portal-2026-12-18.js`
- Integration and real-device test checklist: `TELEGRAM_MINI_APP_INTEGRATION.md`
