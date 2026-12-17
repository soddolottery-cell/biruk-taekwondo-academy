# Biruk Taekwondo Academy

A digital management platform for Biruk Taekwondo Academy.

## Product goals

Provide a secure, mobile-friendly system for academy administration, coaching, student self-service, and Telegram communication.

## User roles

- **Admin** — manage students, staff accounts, tuition fees, attendance oversight, reports, grading, and academy settings.
- **Coach** — record attendance, manage training sessions, track student progress, and submit belt-grading assessments.
- **Student** — view profile, attendance, training schedule, belt progress, tuition status, and payment evidence.

## Core modules

1. Authentication and role-based authorization
2. Student registration and profiles
3. Coach and staff management
4. Attendance and training schedules
5. Tuition fees and payment evidence
6. Belt progression and grading
7. Telegram bot notifications and secure account linking
8. Admin dashboard and reports

## Development principles

- Keep development and production environments separate.
- Never commit API keys, service-account JSON, bot tokens, passwords, or other secrets.
- Enforce authorization on the server for every protected operation.
- Validate Telegram Web App data on the server; never trust client-supplied identity fields.
- Test changes before deploying to production.
- Preserve existing production data and behavior unless a change is explicitly reviewed.

## Project status

The repository is initialized, but the application source and framework configuration have not yet been added. Implementation should begin after the existing frontend/backend source is located or supplied.

## Next development steps

1. Add the existing application source and document its framework.
2. Review authentication and Admin / Coach / Student authorization.
3. Audit student registration, attendance, fees, and payment evidence flows.
4. Review Telegram bot account linking and message text.
5. Add automated tests and a safe deployment workflow.
