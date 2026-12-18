# Release QA Checklist

This checklist is the manual release gate for the current development branch. Automated tests use mocked Firestore/API behavior; they do not replace authenticated testing against the staged Worker and a test account.

## Environment and safety

- [ ] Confirm the test is using the intended staging/preview Worker, not the production Worker.
- [ ] Confirm the Worker version under test is version 205 (or a later approved staged version).
- [ ] Use a dedicated test administrator, coach, and student record.
- [ ] Do not use real student/payment records for write tests.
- [ ] Never share passwords, one-time codes, Firebase tokens, or Telegram bot tokens in chat or screenshots.
- [ ] Confirm production deployment traffic remains unchanged during staging tests.

## Authentication and authorization

- [ ] Signed-out requests to protected admin routes are rejected.
- [ ] A signed-in non-admin cannot read student assignment data.
- [ ] A signed-in non-admin cannot assign a coach or training group.
- [ ] A signed-in non-admin cannot promote a student or read promotion audit history.
- [ ] An administrator can access the relevant admin pages and APIs.
- [ ] Student and coach accounts cannot access admin-only portal functions by changing URLs or sending direct API requests.

## Coach and training-group assignment

- [ ] Admin can load the student assignment list.
- [ ] Only active coach accounts appear as assignable coaches.
- [ ] Admin can assign an active coach to a test student.
- [ ] Admin can update the training group.
- [ ] Invalid, inactive, or non-coach account IDs are rejected.
- [ ] Invalid student IDs are rejected.
- [ ] Refreshing the page shows the saved assignment.
- [ ] The audit record identifies the student, changed fields, actor, and timestamp.
- [ ] A stale concurrent update is rejected without overwriting newer data.

## Belt progression

- [ ] Belt choices follow the approved sequence: WHITE → YELLOW → GREEN → BLUE → RED → BLACK.
- [ ] A skipped belt level is rejected.
- [ ] A request with an incorrect expected current belt is rejected.
- [ ] Promotion is blocked unless the administrator confirms Master Coach approval.
- [ ] Successful promotion updates the student and writes the audit record together.
- [ ] A failed/conflicting write leaves both the student record and audit history unchanged.
- [ ] Promotion history displays the correct student, previous belt, new belt, actor, and timestamp.

## Dashboard, reports, and attendance

- [ ] Dashboard totals use verified payment data and show pending submissions separately.
- [ ] Reports load student statistics and payment summaries for an authorized administrator.
- [ ] CSV exports contain the same figures shown on screen.
- [ ] Non-admin roles receive a safe permission message rather than a broken page.
- [ ] Attendance remains marked **Coming soon**; no sample or fabricated attendance rows are displayed.

## Release approval

- [ ] All manual tests above pass in staging.
- [ ] No secrets or personal student/payment data are present in logs, screenshots, or exports shared for review.
- [ ] Latest CI checks pass on the exact branch head.
- [ ] Review the PR diff and confirm no unrelated changes.
- [ ] Obtain explicit owner approval before merging or deploying to production.

## Current known test boundary

The automated suite validates route behavior with mocked dependencies, including role checks, validation, atomic Firestore commit payloads, conflict handling, and frontend script parsing. It does **not** prove live Firebase permissions, real Telegram authentication, or authenticated end-to-end behavior against the staged Worker. Those require the manual staging checks above.


## Telegram language and menu experience — staged Worker version 205

- [ ] Verify English, Amharic, and Afaan Oromoo can each be selected and the preference is retained after reopening the bot.
- [ ] Verify the language-selection alert and confirmation use the selected language.
- [ ] Verify the bot refreshes the menu immediately after language selection without requiring the user to send /start again.
- [ ] Verify the persistent reply keyboard has six localized actions: profile, fees, belt progress, notifications, exam results, and logout.
- [ ] Verify the fee status card (PAID, UNDER REVIEW, and UNPAID) is localized in the selected language.
- [ ] Verify pay-now, pay-for-another-student, payment-proof instructions, and cancellation buttons/messages are localized.
- [ ] Verify empty and published exam-result messages are localized.
- [ ] Verify logout removes the persistent reply keyboard and asks the user to sign in again in the selected language.
- [ ] Verify the Telegram chat-menu button label follows the selected language.
- [ ] Verify no regression to student linking, payment-evidence submission, or notification handling.
- [ ] Confirm version 204 remains staged only; production deployment traffic is not changed.

Version 204 ID: `f8603268-6ed4-421e-a6ab-1856384d72ce`.

Version 205 ID: `92942b8f-c69f-414b-a4d6-f25aaed207b0`.
Preview flag reported by Cloudflare: `has_preview: true`. No authenticated Telegram end-to-end test has been performed yet.


## Student account, phone verification, OTP, and payment prompts — staged Worker version 205

- [ ] Test the existing-student phone-sharing prompt and own-contact validation in English, Amharic, and Afaan Oromoo.
- [ ] Test missing, invalid, duplicate, and already-linked student records; verify the correct localized guidance appears.
- [ ] Test Student ID entry errors and password-login prompts in all three languages.
- [ ] Test OTP verification, expiry, retry-limit, password creation, confirmation, and mismatch messages in all three languages.
- [ ] Test payment-for-another-student ID validation, missing payment accounts, bank-reference/receipt instructions, and cancellation in all three languages.
- [ ] Confirm OTPs and passwords are not exposed in logs or shared screenshots. Use only dedicated test accounts.
- [ ] Confirm existing student linking, OTP expiry, attempt limits, and payment submission rules remain unchanged.
- [ ] Confirm version 205 remains staged only; production deployment traffic is not changed.

Version 205 adds localized common student login, contact verification, OTP/password, and payment guidance. It has not been tested end-to-end with a live Telegram test account.


## Registration date-of-birth and gender localization — staged Worker version 206

- [ ] Select Amharic and verify date-of-birth prompt, skip button, invalid-date guidance, gender heading, and gender choices are in Amharic.
- [ ] Select Afaan Oromoo and verify date-of-birth prompt, skip button, invalid-date guidance, gender heading, and gender choices are in Afaan Oromoo.
- [ ] Select English and verify the same screens remain in English.
- [ ] Verify the emergency-contact phone validation message is localized in the selected language.
- [ ] Verify all date parsing, optional DOB behavior, gender values, registration steps, and stored application fields remain unchanged.
- [ ] Verify version 206 remains staged only; do not deploy to production until the three-language test passes.

Version 206 ID: `f3cd0514-168b-4156-b204-cc46f7cd6fcb`.
Cloudflare reported `has_preview: true` and accepted the Worker version with no upload errors. No authenticated Telegram end-to-end test has been performed.


## Registration review summary consistency — staged Worker version 207

- [ ] Complete registration in English and verify the review screen displays the entered full name, phone, DOB, gender, emergency contact, emergency phone, and notes.
- [ ] Repeat in Amharic and confirm every field label, gender value, optional-field marker, instruction, and approval note is translated.
- [ ] Repeat in Afaan Oromoo and confirm every field label, gender value, optional-field marker, instruction, and approval note is translated.
- [ ] Compare the review screen reached by entering notes with the review screen reached by pressing Skip; both must show the same field values and formatting.
- [ ] Confirm entered notes are preserved on the review screen; skipped notes display an explicit optional/not-provided marker.
- [ ] Confirm missing DOB/emergency details remain optional and are not fabricated or populated with sample values.
- [ ] Confirm Confirm & Submit sends one pending application only; student ID allocation and Telegram auto-linking still occur only after academy approval.
- [ ] Confirm the duplicate-pending-application guard still prevents a second pending application for the same phone number.
- [ ] Confirm version 207 remains staged only; production traffic is unchanged.

Version 207 ID: `b43d475b-4a63-4ae5-b8f4-fb53fdfe3fef`.
Cloudflare accepted the Worker package with no upload errors and reported `has_preview: true`. No authenticated Telegram end-to-end test has been performed.


## Telegram Help and Student Portal commands — staged Worker version 208

- [ ] In English, send /help and verify all commands are explained clearly.
- [ ] In Amharic, send /help and verify the help content is in Amharic.
- [ ] In Afaan Oromoo, send /help and verify the help content is in Afaan Oromoo.
- [ ] In each language, send /portal and verify the matching translated launch prompt and button are shown.
- [ ] Tap Open Student Portal in a dedicated Telegram test account and verify the existing /portal page loads correctly.
- [ ] Confirm the Web App URL matches the URL configured by the bot's existing setChatMenuButton behavior.
- [ ] Confirm /help and /portal do not change the user's saved language or active registration/payment session.
- [ ] Confirm version 208 remains staged only; production traffic remains unchanged.

Version 208 ID: `1a82ec34-d6fc-46c8-9e3e-ca94d407fbcd`.
Cloudflare accepted the Worker package with no upload errors and reported `has_preview: true`. Portal launch has not been tested through an authenticated Telegram client.


## Telegram payment approval/rejection language — staged Worker version 209

- [ ] Submit a pending payment receipt using a dedicated test student linked to Telegram.
- [ ] Approve the receipt as an authorized administrator; confirm the linked student receives a localized approval message in English, Amharic, or Afaan Oromoo according to the saved Telegram preference.
- [ ] Repeat with a rejected receipt; confirm the linked student receives the correct localized rejection guidance.
- [ ] Verify the notification is sent only to the Telegram account linked to the beneficiary student ID on the payment record, not the payer or another student.
- [ ] Verify a missing language preference safely falls back to English.
- [ ] Verify a Telegram notification failure does not undo or alter the saved payment decision.
- [ ] Verify payment status and audit fields remain unchanged except for the existing approved/rejected decision.
- [ ] Confirm version 209 remains staged only; production traffic is unchanged.

Version 209 ID: `91726a8c-eb2c-4c33-ad7d-e641828e9159`.
Cloudflare accepted the Worker package with no upload errors and reported `has_preview: true`. Authenticated payment approval/rejection testing has not been performed.


## Staff login and role-aware navigation review — 18 Dec 2026

- [ ] Sign in with an active ADMIN account; confirm the server returns a valid session and the correct role is shown in the portal.
- [ ] Sign in with a COACH account; confirm only permitted coach workflows are visible and direct requests to ADMIN-only APIs still return 403.
- [ ] Sign in with a REGISTRATION_OFFICER account; confirm only permitted registration workflows are visible and direct requests to ADMIN-only APIs still return 403.
- [ ] Sign in with a STUDENT_ADMIN account; confirm the narrow student-management scope is respected in both navigation and direct API requests.
- [ ] Confirm inactive or removed staff roles cannot retain access by reusing an old session token.
- [ ] Confirm expired/invalid tokens clear the session and return the user to login.
- [ ] Confirm the portal never trusts a role value from local/session storage or a client request.
- [ ] Confirm the server-verified role endpoint returns only the minimum session fields required by the UI.

**Review finding:** the current frontend stores the Firebase ID token and checks access through `GET /students?limit=1`, but does not yet fetch a verified staff role for role-aware navigation. This is a usability gap, not a replacement for backend authorization. Do not implement a new Worker endpoint until the exact latest staged Worker source is available, to avoid overwriting versions 206–209.


## Staff login response resilience — branch commit 0e33b972

- [ ] Submit invalid credentials and confirm the user sees a readable sign-in error without being redirected.
- [ ] Simulate a network failure and confirm the page shows a connection message and allows retry.
- [ ] Simulate an HTML/non-JSON response from the login endpoint and confirm no raw JSON parser error is shown.
- [ ] Simulate an HTML/non-JSON response from the academy access-check endpoint and confirm no session token is stored.
- [ ] Confirm the session token is saved only after the protected academy access check succeeds.
- [ ] Confirm the submit button returns to its ready state after success or failure.
- [ ] Confirm expired/invalid sessions still return the user to the login page when the Admin Portal API responds with 401.

The login JavaScript is syntax-checked by GitHub Actions, and a regression test checks non-JSON handling and token-save ordering. Browser-based sign-in with real Firebase credentials has not been performed.


## Premium Telegram Student Portal redesign — staged Worker v210

- [ ] Review `STUDENT_PORTAL_DESIGN_REVIEW_V210.md` and open the [v210 Student Portal preview](https://882cd068-biruk-taekwondo-api.biruktesfa8181.workers.dev/portal).
- [ ] Confirm the redesigned sign-in is compact and the duplicated welcome panel is removed from the sign-in state.
- [ ] Confirm Student ID and PIN fields remain keyboard-friendly and correctly labelled.
- [ ] Confirm Show/Hide PIN works with mouse, touch, and keyboard.
- [ ] Confirm existing Student ID/PIN sign-in and first-time PIN activation work with a dedicated test student.
- [ ] Confirm Telegram signed init-data auto-login still works for an already-linked test student.
- [ ] Switch Telegram between light and dark themes; verify app colors and Telegram shell colors remain legible.
- [ ] Verify top and bottom safe-area spacing and bottom navigation on Android Telegram.
- [ ] Confirm Home, Profile, Fees and Exams navigation loads the existing live student data.
- [ ] Confirm fee receipt submission, profile photo, exam result, refresh, and logout flows remain unchanged.
- [ ] Confirm no sample attendance or fabricated student, belt, fee, or examination data appears.
- [ ] Verify errors and loading states on a slow or briefly disconnected mobile connection.
- [ ] Keep Worker v210 staged until the authenticated manual QA is complete and release approval is explicitly granted.

Worker v210 ID: `882cd068-18ca-4c13-9a00-f0b219db6ac6`. Base source was Worker v209. A version-specific URL is available. Static source checks confirmed the premium CSS block, PIN toggle, Telegram theme-change handler, signed Telegram auto-login route, student payment route, and exam-results flow. Visual testing in a live authenticated Telegram client has not yet been performed.


## Canva Student Mini App direct implementation — Worker v211

- [ ] Open [Worker v211 Student Portal preview](https://227b46e7-biruk-taekwondo-api.biruktesfa8181.workers.dev/portal) inside Telegram Android.
- [ ] Confirm Telegram-first sign-in is primary, with Student ID/PIN hidden until requested.
- [ ] Confirm a linked Telegram account auto-signs in and the Continue with Telegram button can retry.
- [ ] Confirm unlinked or external-browser users receive clear guidance and can reveal Student ID/PIN.
- [ ] Confirm account activation remains available and uses the existing registered phone workflow.
- [ ] Confirm the home screen shows only live student profile, coach, schedule and membership details; missing fields use neutral states.
- [ ] Confirm Home, Belts, Fees and Exams navigation works, and Profile remains accessible from Home.
- [ ] Confirm belt path reflects the saved current belt and the established academy rank sequence without invented grading dates.
- [ ] Confirm membership status, payment history, receipt submission and exam APIs remain operational.
- [ ] Confirm available examinations and released exam results both load.
- [ ] Confirm no Check-in/attendance action appears without a verified attendance backend.
- [ ] Confirm Telegram theme changes, native header colors, and bottom safe-area spacing.
- [ ] Complete the authenticated test cases in STUDENT_PORTAL_DESIGN_REVIEW_V211.md.
- [ ] Keep v211 staged until all manual QA and explicit release authorization are complete.

Worker v211 ID: `227b46e7-7e61-4dba-8907-37195453b012`. Source is saved in GitHub as `student-portal-v211.html`. GitHub Actions includes an inline JavaScript syntax and student-workflow regression test. Production remains Worker v199.


## Student Mini App v212 — exam screen loading regression

- [ ] Open Exams from the bottom navigation and confirm published results load automatically.
- [ ] Confirm available examinations also load on the same screen.
- [ ] Open Exams from the Home shortcut and confirm it uses the same single navigation flow.
- [ ] Confirm no duplicate exam/result requests occur from one navigation action.
- [ ] Confirm an empty published-results state is shown when no results exist.
- [ ] Confirm an empty available-exams state is shown when no exams are assigned.
- [ ] Confirm loading or API errors appear in the correct results or exams area.
- [ ] Confirm belt-path display recognizes belt labels with common suffixes such as "Belt" or dan/rank text.
- [ ] Keep v212 staged until authenticated Telegram Android QA passes.

Worker v212 ID: `6b7ee023-05fe-40db-ad1d-d5693a4e3f1f`. Production remains v199.


## Student Mini App v213 — Telegram theme QA

- [ ] Open the v213 preview in Telegram with light theme enabled.
- [ ] Confirm header, background, cards, buttons, forms and bottom navigation use Telegram's light theme colors.
- [ ] Switch Telegram to dark theme while the Mini App is open.
- [ ] Confirm the `themeChanged` event updates the page without a reload.
- [ ] Confirm text, hint, section separators, inputs and navigation remain readable in dark theme.
- [ ] Confirm gold academy accents remain visible without reducing contrast.
- [ ] Switch back to light theme and confirm no dark colors remain stuck.
- [ ] Confirm Telegram header, app background and bottom bar colors remain synchronized.
- [ ] Confirm bottom navigation respects Telegram safe-area insets on Android.
- [ ] Test Student ID/PIN fallback in both themes.
- [ ] Test fees, receipt form, exams and belt path in both themes.
- [ ] Keep v213 staged until manual Telegram Android theme QA is complete.

Worker v213 ID: `775b754f-f57a-4131-87aa-f90251978d32`. Production remains v199.


## Student Mini App v214 — mobile UX and accessibility regression

- [ ] Verify the portal has no horizontal scrolling on common Android phone widths, including narrow 320–360px screens.
- [ ] Verify all bottom navigation items remain tappable and labels do not overlap.
- [ ] Verify the bottom navigation does not cover the last card or action; check Telegram's Android safe-area inset.
- [ ] Verify keyboard focus is visible on buttons, links, and form controls when using an external keyboard.
- [ ] Verify long student names, IDs, fee references, and exam titles wrap without breaking the layout.
- [ ] Verify reduced-motion settings suppress nonessential transitions and animations.
- [ ] Navigate Home, Belts, Fees, and Exams; confirm the active item exposes `aria-current="page"` and the state updates when navigating.
- [ ] Confirm the existing Telegram theme, sign-in, profile, fee, and exam workflows remain unchanged.
- [ ] Keep the UI preview isolated from production; do not enter real credentials into a preview using placeholder secrets.

The v214 UI patch closes a malformed style-block boundary and adds mobile overflow, safe-area, touch-target, focus-visible, reduced-motion, and active-navigation accessibility safeguards. Static regression tests cover these safeguards; authenticated visual QA on an Android Telegram client is still required.
