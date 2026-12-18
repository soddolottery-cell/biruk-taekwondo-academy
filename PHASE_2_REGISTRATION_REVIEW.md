# Phase 2 — Student Registration Review

Audit date: 2026-12-18

## Existing implementation verified in the current Worker source

- Registration collects full name and phone; date of birth is optional.
- Gender is collected through callback buttons.
- Emergency contact, emergency phone and notes are optional.
- Registration progress prompts are present.
- A `REG_REVIEW` state is saved before submission.
- Both typed notes and the Skip Notes button lead to the review screen.
- Review offers `REG_CONFIRM` and `REG_CANCEL`.
- Confirm requires the session to remain in `REG_REVIEW` and checks name, phone and gender.
- Telegram submission creates a `studentApplications` record with `PENDING` status and Telegram metadata.
- Cancel clears the Telegram session without creating an application.
- Administrator approval is restricted to ADMIN and allocates the Student ID in a Firestore transaction with concurrency preconditions.
- Approval creates the student record and, when Telegram metadata is present, the Telegram link.

## Gaps found

1. The Skip Notes review summary currently displays Notes as "Not provided" unconditionally; this is correct only for the skip path, while typed notes are displayed correctly.
2. Telegram duplicate detection currently scans application records and checks matching normalized phone for PENDING status. It does not perform an explicit existing-student lookup in this confirmation path.
3. The review summary does not show a clear field-level warning if an optional value is absent; absence is represented as "Not provided".
4. Registration prompts are only partly localized. Several validation/error prompts and the password/payment receipt steps remain English-only.
5. There is no explicit edit-field action from the review screen; users must cancel and restart if they notice an error.
6. Registration confirmation and duplicate handling have not been tested with real Telegram accounts and staging Firestore data.

## Safe next implementation sequence

### P2.1 — Review quality
- Keep the review-before-submit behavior.
- Add a "Start again" or "Edit details" route only after deciding the safest state transition.
- Make review output consistent for all optional fields.
- Preserve existing callback names until compatibility is verified.

### P2.2 — Duplicate and existing-student handling
- Normalize Ethiopian mobile numbers consistently (remove spaces/punctuation and normalize country prefix).
- Search pending applications and active student records with pagination; never rely on the first 100 records.
- If an active student record matches, do not create a second student application. Explain how to use the existing-student account-linking flow.
- If a pending application matches, tell the user it is already awaiting review.
- Do not automatically link a Telegram account based on a matching phone number alone.

### P2.3 — Validation and language
- Apply the same phone/date/name validation in bot and API.
- Translate registration prompts, validation errors, review labels and success messages into English, Amharic and Afaan Oromoo.
- Keep optional fields optional.
- Do not ask for or store unnecessary sensitive information.

### P2.4 — Verification
- Test new registration, skip optional fields, invalid phone, invalid date, duplicate pending application, existing active student, cancel, double-tap confirm and approval.
- Confirm one application only is created after repeated confirmation callbacks.
- Confirm student ID is assigned once at approval and Telegram link is created only through the existing approval flow.
- Use a staging dataset for destructive/duplicate tests.

## Release decision

No production code was changed or deployed as part of this review. The existing registration flow already includes review, confirm, cancel, pending approval and admin-controlled ID allocation. Remaining changes should be implemented after the above tests are prepared so duplicate detection and state transitions do not risk creating incorrect student records.
