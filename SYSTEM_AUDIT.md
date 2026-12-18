# Biruk Taekwondo Academy — Phase 1 System Audit

Audit date: 2026-12-18  
Repository: `soddolottery-cell/biruk-taekwondo-academy`  
Branch reviewed: `main`

## 1. Existing platform components verified

| Component | Verified state | Evidence |
|---|---|---|
| Admin web portal | Existing single-page admin interface in `index.html` | Source contains dashboard, student directory, finance, exams, staff & roles, settings and profile UI |
| Admin login | Separate `login.html` | Existing authentication page |
| Cloudflare Worker | Existing deployed Worker `biruk-taekwondo-api` | Current Worker source retrieved and deployment configuration inspected |
| Firestore | Existing integration used by Worker | Existing application, payment, exam, role and Telegram preference workflows reference Firestore |
| Telegram bot | Existing student-facing bot flows | Existing Worker contains registration, student menu, payment and belt-progress logic |
| GitHub Pages | Configured project website | Existing project URL is documented in the repository history |

## 2. Existing Admin Portal areas found in source

- Overview / dashboard and membership metrics
- Student directory, search and status/belt filters
- Student profile view and editing
- Fees & Payments
- Payment history and payment submission review
- Manual payment recording
- Monthly fee configuration and fee history
- Payment receiving accounts
- Examinations and exam creation/publishing
- Staff & Roles
- Settings and API connection information

The admin page is a large single-file application. A future redesign should first extract reusable styles/components only where this can be done without breaking its existing API integration.

## 3. Existing Telegram/student capabilities found in Worker source and prior deployment inspection

- New student registration application
- Existing student account linking
- Student profile
- Fee/payment and receipt workflows
- Belt progress
- Notifications
- Published examination results
- Language preferences: English, Amharic and Afaan Oromoo
- Registration applications remain pending for staff review
- Student ID assignment remains tied to the existing approval workflow

The Telegram bot and Mini App are distinct experiences and should share the same student identity and backend authorization rules.

## 4. Existing backend areas verified

The Worker source includes student, finance/payment, fee settings, payment accounts, examination, staff role, Telegram preference, and Telegram webhook logic. Existing deployed bindings must be retained when publishing a new Worker version.

Existing staff role controls and audit behavior must be preserved. The current Admin Portal has a Staff & Roles interface and the Worker has role-management endpoints.

## 5. Gaps and risks to resolve during implementation

1. **No reliable automated end-to-end test suite was confirmed in the repository.** Add tests before large production changes.
2. **Admin UI is concentrated in one large HTML file.** This increases regression risk during redesign.
3. **Telegram registration experience needs a complete review-and-confirm step and consistent field validation.**
4. **Telegram belt photo delivery has a reported production issue:** user screenshot shows text-only belt response; this is not considered fixed until an actual Telegram photo delivery test succeeds.
5. **Role permissions must be tested at the API layer**, not only hidden in the frontend.
6. **Student profile photo support and age display need schema/API review** before UI promises are made.
7. **Payment status, fee period, receipt review and manual payment workflows require regression tests** before finance UI changes.
8. **Telegram Mini App identity must be validated server-side**; client-provided student IDs or Telegram IDs must not be trusted.

## 6. Phase 1 design and scope decisions

### Student experience
- Telegram-linked access; no routine logout action.
- Remove the student PIN page/tab from the student navigation as requested, while retaining appropriate server-side account protections.
- Keep only Home, Profile, Fees, Belt Progress, Exams and Notifications.
- Profile should show name, student ID, age when date of birth exists, current belt, membership status and profile photo when available.
- Do not show full phone numbers in general student screens.

### Admin experience
- Keep the existing Admin Portal login and staff role model.
- Focus on registrations, student records, payments, fees, exams and belt promotions.
- Use confirmation and audit logging for sensitive staff actions.
- Keep payment reconciliation and approval separate from student self-service.

### Visual system
- Premium but restrained navy, white and gold.
- Mobile-first, full-width Mini App layout.
- Short headings, clear status labels, compact cards and predictable navigation.
- Avoid decorative clutter, unnecessary modules and long explanatory text.

## 7. Safe implementation rules

- Preserve current Firestore collections and existing production records.
- Preserve Cloudflare Worker bindings and compatibility settings.
- Do not change real student/payment data during development.
- Do not remove or weaken existing staff authorization.
- Validate source and run available tests before deployment.
- Distinguish source changes, deployment success and live user testing in release notes.

## 8. Phase status

- [x] Phase 1 initial repository and Worker source inspection
- [x] Existing feature inventory and scope guardrails documented
- [ ] Complete endpoint-by-endpoint permission matrix
- [ ] Confirm Mini App source/build structure and Telegram Web App integration
- [ ] Add regression tests for critical existing flows
- [ ] Begin Phase 2 registration improvements after the audit checklist is complete
