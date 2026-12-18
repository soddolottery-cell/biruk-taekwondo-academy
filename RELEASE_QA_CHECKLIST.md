# Release QA Checklist

This checklist is the manual release gate for the current development branch. Automated tests use mocked Firestore/API behavior; they do not replace authenticated testing against the staged Worker and a test account.

## Environment and safety

- [ ] Confirm the test is using the intended staging/preview Worker, not the production Worker.
- [ ] Confirm the Worker version under test is version 203 (or a later approved staged version).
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
