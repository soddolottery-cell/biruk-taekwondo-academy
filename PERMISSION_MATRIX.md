# Backend Permission Matrix — Phase 1

This matrix is based on the current Cloudflare Worker source inspection. It records verified controls and identifies areas that still need route-by-route regression testing. It is not a claim that every route has passed end-to-end tests.

## Authentication principals

| Principal | Authentication | Verified constraints |
|---|---|---|
| Academy staff | Firebase ID token, verified by Worker; active `userRoles/{uid}` record required | Role must be one of ADMIN, COACH, REGISTRATION_OFFICER, STUDENT_ADMIN |
| Student Admin | Same staff authentication | Explicitly restricted in `requireAuthorized` to `/students` and GET/PATCH student profile operations |
| Telegram administrator | Telegram Web App init data validated by Worker, then matched to active academy administrator | Not accepted from a client-supplied role or Telegram user ID alone |
| Student | Student portal session/token verified by Worker | Student identity is resolved from verified session; student-specific endpoints should use session student ID, not an untrusted request parameter |
| Telegram bot user | Telegram webhook secret token required | Student account linking uses the academy's existing phone/contact and student-link workflow |

## Verified high-risk operations

| Operation | Verified authorization/control | Implementation notes |
|---|---|---|
| Staff role assignment | ADMIN-only role update endpoint | Prevents self-role changes and ADMIN downgrade; writes role audit record |
| Student directory | Staff role authentication; STUDENT_ADMIN has narrow route restriction | Student Admin cannot access unrelated staff functions through this guard |
| Exam administration | ADMIN-only create/manage/grade operations | Exam creation validates title, audience, dates, question count and points |
| Student exam submission | Verified student session | Eligibility, exam window and one-attempt checks are applied |
| Payment approval/rejection | ADMIN-only | Requires PENDING state; uses Firestore update-time precondition to prevent stale concurrent decisions; writes review metadata and updates period lock |
| Manual payment recording | Admin-authenticated endpoint | Validates period, amount, payment method and payment-period lock; writes payment and audit records atomically |
| Telegram Admin | Verified Telegram Web App init data plus active admin mapping | Rejects unlinked/inactive Telegram accounts |

## Staged belt and coach administration routes — not production

The following routes are included in Cloudflare Worker version **203** for pre-release testing. Version 203 is uploaded but not deployed; production remains on version 199. These controls must not be treated as active in production until a separately approved deployment is completed.

| Route | Required role | Control |
|---|---|---|
| `POST /admin/student-belt-promotions/:studentId` | ADMIN | Requires explicit Master Coach approval confirmation, exactly one next belt in the configured progression, active student status, matching expected current belt, and Firestore update-time precondition; creates `studentBeltPromotionAudit` entry |
| `GET /admin/student-belt-promotion-audit` | ADMIN | Returns the latest 200 promotion audit records |
| `GET /admin/student-assignments` | ADMIN | Returns active coaches and a limited student assignment projection |
| `PUT /admin/student-assignments/:studentId` | ADMIN | Validates active COACH account and records coach/group changes in `studentAssignmentAudit` |
| `GET /admin/student-assignment-audit` | ADMIN | Returns the latest 200 assignment audit records |

The current unit tests use mocked Firestore/helper functions. They validate route decisions and data shaping, but do not prove the live Firebase credentials, Firestore rules, or browser sign-in flow. Authenticated integration tests remain a release gate.

## Data ownership and access rules for the upgrade

| Data | Student | Registration Officer | Student Admin | Coach | Admin |
|---|---|---|---|---|---|
| Own profile | Read; permitted self-service fields only | View as needed for intake | Manage directory/profile within allowed fields | View assigned students only (to be verified) | Full authorized management |
| Other students' private profile | Deny | Only intake/assigned workflow | Student directory/profile scope | Assigned students only (to be verified) | Authorized |
| New registration application | Create own application | Review/approve per current workflow (verify exact route) | No approval permission unless explicitly granted | No | Authorized |
| Fee status/history | Own only | Read if needed for intake (verify) | No payment decision permission | No | Authorized |
| Payment receipt | Submit own receipt | No approval | No approval | No | Review/approve/reject |
| Belt promotion | Read own | No | No | No | ADMIN-only approval; Master Coach approval must be confirmed and each promotion is audited |
| Exam results | Own published results | No | No | Assigned students only (verify) | Create, grade and publish |
| Staff roles | Deny | Deny | Deny | Deny | Manage with audit |

**Important:** Items marked “to be verified” or “verify” are policy targets, not confirmed existing permissions. They must be checked against the complete route dispatch and data query scopes before those roles are enabled for the workflow.

## Security checks required before release

1. Confirm every staff route calls `requireAuthorized` or a stricter purpose-built guard before reading or mutating protected data.
2. Confirm every student route verifies a student token and scopes reads/writes to the session's student ID.
3. Confirm Telegram Mini App routes validate signed `initData` server-side and never trust a client-supplied Telegram ID, student ID or role.
4. Confirm registration approval and student ID allocation are restricted to authorized staff and are concurrency-safe.
5. Confirm profile edits use field allow-lists; students cannot edit belt, status, fee balance, exam grade or staff-only fields.
6. Confirm payment decisions remain ADMIN-only and cannot be bypassed by bot callback data or direct API calls.
7. Confirm receipt downloads require staff authorization and valid storage keys.
8. Confirm staff role changes, payment decisions, registration approvals, belt promotions and exam grading are audited.
9. Confirm rate limits and duplicate protection for login, registration, payment submission and Telegram linking.
10. Test denied requests as well as successful requests for every role.

## Regression test scenarios

- Unauthenticated request to every protected staff/student endpoint returns 401/403.
- Inactive staff role cannot access staff endpoints.
- Student Admin can read/update permitted student profile fields but cannot change belt/status or access fees, exams, payments, settings or roles.
- Student A cannot read or mutate Student B's profile, payment, receipt, exam attempt or notifications by changing IDs.
- Telegram init data with invalid hash, expired auth date or altered user data is rejected.
- Registration duplicate pending phone is detected; existing active student is directed to account linking.
- Payment approval is rejected for already reviewed submissions and stale update times.
- Receipt file access is denied without staff authorization.
- Coach and Registration Officer cannot perform Admin-only financial or role-management actions.
- All audit records contain actor, action, target, timestamp and reason where appropriate.

## Phase 1 permission audit status

- [x] Confirm Firebase staff token and active role validation in Worker source.
- [x] Confirm Student Admin's explicit narrow route guard.
- [x] Confirm Telegram Web App init-data validation and admin account mapping.
- [x] Confirm ADMIN-only payment decision logic and concurrency precondition.
- [x] Confirm ADMIN-only exam creation/grading controls.
- [ ] Build exhaustive endpoint-by-endpoint route map from the Worker dispatch.
- [ ] Verify all student endpoints enforce ownership at the data query/mutation level.
- [ ] Verify registration approval and student ID allocation permissions.
- [ ] Run role-based negative tests against a staging environment.
- [ ] Complete production-safe regression tests before any backend changes.


## Staff portal frontend authentication review — 18 Dec 2026

This review inspected the current branch's `login.html` and `index.html` without changing production code.

- The login page calls `POST /auth/login`, receives a Firebase ID token, and stores it in session storage as `bt_admin_token`.
- After login, the page calls `GET /students?limit=1` as an account check. This confirms that the token can access that endpoint, but the frontend does not receive or display a verified staff role from this response.
- The dashboard checks for a stored token and sends it as a bearer token on API calls. A 401 clears the session; a 403 is displayed as a permission error.
- The dashboard navigation is currently rendered as a common static navigation. The inspected frontend does not first fetch a verified staff session/role and hide or disable role-inappropriate navigation items.
- The avatar is derived from the stored email, not a verified display name or role.

### Required next implementation step

Before adding frontend role-based navigation, expose or reuse a server-verified staff session endpoint that returns only the authenticated user's UID, active status, and allowed role. Do not infer role from email, browser storage, a client-supplied role, or Firebase token claims unless the Worker explicitly verifies those claims. Keep Worker route authorization authoritative; frontend navigation is only a usability layer.

The complete Worker source for the latest staged version was not available through the version metadata endpoint during this review. Therefore no new session endpoint or Worker version was authored in this step; adding one without the exact latest source would risk overwriting staged changes. Existing production behavior was not changed.


## Staged Telegram bot localization — Worker versions 204–209

The following changes are staged in Cloudflare Worker versions 204–209 and are not part of the current production deployment (version 199). They must be verified in a dedicated Telegram test account before release:

| Version | Staged scope | QA status |
|---|---|---|
| 204 | Language menus, prompts, fee and examination-related bot messages | Authenticated Telegram QA pending |
| 205 | Student login, phone verification, OTP, registration entry and payment prompts | Authenticated Telegram QA pending |
| 206 | Registration date-of-birth and gender controls plus validation prompts | Authenticated Telegram QA pending |
| 207 | Consistent localized registration review summary, including optional fields and translated gender values | Authenticated Telegram QA pending |
| 208 | Localized /help and Student Portal launch command | Authenticated Telegram QA pending |
| 209 | Language-aware payment approval and rejection notifications, with English fallback | Authenticated payment/Telegram QA pending |

These stages do not establish that the end-to-end flows have passed. In particular, confirm that the payment notification language is read from the intended Telegram preference record and that only the Telegram account linked to the payment beneficiary receives the notification. Do not infer permission changes from localization work; backend role guards remain authoritative.
