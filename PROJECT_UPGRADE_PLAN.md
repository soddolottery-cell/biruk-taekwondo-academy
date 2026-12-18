# Biruk Taekwondo Academy — 5-Phase Upgrade Plan

## Product rules
- Student-first Telegram bot and Telegram Mini App.
- Separate staff Admin Portal with role-based access.
- Clean premium visual system: navy, white, restrained gold; mobile-first; short labels; fast navigation.
- Keep existing Firebase/Firestore records, Cloudflare Worker bindings, routes, and student IDs compatible.
- No logout in the student Telegram experience; Telegram identity remains linked. No student PIN page or PIN tab in the student navigation.
- Never expose another student's private records. Staff approval remains required for new registrations and sensitive record changes.
- No unnecessary features, public social feed, gamification, AI chatbot, or extra roles unless later requested.

## Phase 1 — Audit, safety baseline, and design system
- Inventory current Worker routes, Firestore collections, Telegram flows, admin screens, and student Mini App screens.
- Map each screen to its existing API and permissions.
- Establish reusable mobile UI tokens and components.
- Verify current production deployment and bindings; document known defects.
- Deliverable: approved route/feature map, UI design system, regression checklist.

## Phase 2 — Student onboarding and Telegram bot
- Short, guided registration with validated fields, clear progress, review-before-submit, and cancel/back actions.
- Detect duplicate pending applications and existing student records.
- Keep applications pending until staff approval; assign student ID only through existing approval process.
- Improve bot messages with concise, localized English, Amharic, and Afaan Oromoo copy.
- Add reliable photo delivery for belt ranks with a readable text fallback.
- Deliverable: complete student registration and student bot flows.

## Phase 3 — Student Mini App
- Full-screen, Telegram-native mobile layout with compact header and bottom navigation.
- Home dashboard: welcome, current belt, fee status, next training/exam notice.
- Profile: student photo, name, student ID, age/date of birth when available, belt, membership status, masked phone.
- Fees: current period, paid/unpaid status, payment history, receipt submission.
- Belt progress: clear belt image, current/next level, promotion history.
- Exams: published results and exam history.
- Notifications: academy announcements only.
- Remove logout and PIN pages from the student experience; keep account security behind Telegram-linked identity and server-side checks.
- Deliverable: redesigned, responsive Mini App with concise screens.

## Phase 4 — Admin Portal and academy operations
- Dashboard: pending registrations, active students, fee summary, recent payments, upcoming exams.
- Student management: search, filters, profile, photo, contact, belt, status, attendance and history.
- Registration review: approve/reject with audit trail and safe student ID assignment.
- Fees and payments: record/reconcile payments, review receipts, payment history, outstanding fee report.
- Exams and belt promotions: enter/publish results and record authorized promotions.
- Staff access: least-privilege roles, audit logs, confirmation for sensitive actions.
- Deliverable: consistent admin workflows backed by permission-checked APIs.

## Phase 5 — Quality assurance, security, and release
- Test every student and staff role against allowed and denied actions.
- Test registration duplicates, Telegram identity linking, payments, receipts, images, and mobile layouts.
- Validate API input, authorization, audit events, rate limits, and error handling.
- Run regression checks against existing student and payment records.
- Release in a controlled deployment, verify production health, and prepare rollback.
- Deliverable: tested production release and short admin/user guide.

## Scope guardrails
- Existing Firebase project, Firestore data, Cloudflare Worker, GitHub Pages site, and Telegram bot are retained unless a migration is explicitly approved.
- No destructive database migration or changes to real student/payment records during development.
- Features are considered complete only after code validation and practical end-to-end testing.
