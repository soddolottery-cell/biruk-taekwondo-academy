# Canva Design Implementation — Student Portal v211

Date: 18 December 2026  
Canva design reference: [Biruk Taekwondo Academy Student Mini App UI/UX Concept](https://www.canva.com/d/gXbyplYi3BceNW-)

## Design decisions applied

The eight-page Canva concept was translated into the existing Telegram Mini App rather than replacing its authentication or backend.

### Sign-in
- Telegram-first CTA calls the existing signed Telegram init-data authentication flow.
- Student ID and PIN remain available as a secondary, collapsible fallback.
- First-time PIN activation stays available inside the fallback path.
- Students can open the existing academy bot from the sign-in screen.

### Student home
- Student name and current belt are prominent.
- Member since, assigned coach and next grading date render only when those fields exist on the live student record; otherwise they show a neutral "Not recorded" / "Not scheduled" state.
- Training group, training days and class time are read from the existing student profile fields.
- Membership status and next-payment information continue to use the current `/student/me` fee payload.

### Belt progression
- Adds a dedicated Belts navigation destination with a vertical belt path.
- The order used is WHITE, YELLOW, GREEN, BLUE, RED, BLACK, matching the academy progression configured in the existing admin portal.
- The current rank comes from the student's saved profile. Prior and upcoming levels are shown as sequence context; no progression dates or grading outcomes are invented.
- The next belt uses the student's saved `nextBelt` field when present, otherwise the next rank in the academy's established sequence.

### Membership and exams
- Membership keeps the current payment status, billing period, due date, receipt submission and payment history endpoints.
- Exam results are presented before assigned online exams, while retaining the existing exam list, attempt submission and published-result loading functions.
- No amount, payment state, examination score or feedback is fabricated.

## Telegram and accessibility
- Keeps Telegram theme change handling and native shell color synchronization.
- Keeps safe-area and responsive navigation behavior.
- Adds clear button names, live login feedback and accessible show/hide PIN state.
- Four primary destinations are Home, Belts, Fees and Exams. Profile remains accessible from the Home shortcut.

## GitHub and Cloudflare
- GitHub source: `student-portal-v211.html`.
- Added GitHub regression coverage that parses the page's inline JavaScript and checks the student endpoints, navigation destinations, unique IDs and absence of the concept-only check-in action.
- Cloudflare Worker v211 ID: `227b46e7-7e61-4dba-8907-37195453b012`.
- v211 was built from exact Worker v210 source. All 10 existing secret and rate-limit bindings were inherited from v210.
- Version-specific preview: https://227b46e7-biruk-taekwondo-api.biruktesfa8181.workers.dev/portal
- Production remains on Worker v199. v211 is staged only, not deployed.

## Manual QA gate
- [ ] Test Telegram auto-login with an already-linked test student.
- [ ] Test an unlinked Telegram account and reveal Student ID/PIN fallback.
- [ ] Test first-time PIN activation and existing Student ID/PIN login.
- [ ] Check live profile name, current belt, member date, coach and training schedule values.
- [ ] Confirm missing fields show neutral states rather than fake values.
- [ ] Open Home, Belts, Fees and Exams on Telegram Android.
- [ ] Check belt progression against a dedicated test record for each representative rank.
- [ ] Check fee status, receipt upload and payment history against a test student.
- [ ] Check published exam results, exam availability and exam submission.
- [ ] Switch Telegram light/dark themes and test bottom safe-area padding.
- [ ] Test small-screen, keyboard-open and reduced-motion behavior.
- [ ] Confirm v211 is not deployed to production until all tests and release approval are complete.

Static source validation confirms the embedded portal, required design markers, preserved student endpoints, inherited bindings and unique element IDs. GitHub Actions browser-script syntax testing is the next automated gate. No authenticated Telegram end-to-end test has been represented as complete.


## Follow-up refinement — Worker v212

- Fixed navigation behavior so every entry into the Exams screen loads both released examination results (`/student/exam-results`) and currently assigned examinations (`/student/exams`).
- Centralized exam data loading in the screen controller so the bottom navigation, Home shortcut, and legacy Exams entry use the same behavior without duplicate requests.
- Belt-path normalization now recognizes saved belt labels that include additional belt/grade wording, not only an exact rank string.
- Exact v212 source is saved as `student-portal-v212.html`.
- Cloudflare Worker v212 ID: `6b7ee023-05fe-40db-ad1d-d5693a4e3f1f`.
- Preview: https://6b7ee023-biruk-taekwondo-api.biruktesfa8181.workers.dev/portal
- All 10 bindings are inherited from v211. Production remains on v199; v212 is staged only.
- GitHub regression coverage now syntax-checks v212 and checks that both result and exam loading run whenever the Exams page opens.


## Follow-up refinement — Worker v213 (Telegram theme support)

- Student Mini App now reads Telegram `themeParams` and applies available background, secondary/section background, text, hint, link, button, button text and separator colors as CSS variables.
- Telegram `colorScheme` selects the light or dark color scheme and toggles a dark-theme class on the portal body.
- Added dark-theme treatments for navigation, cards, inputs, form controls, exam/fee panels, belt progression and status notices.
- The existing `themeChanged` event refreshes the theme without reloading the app.
- Existing safe-area padding and Telegram header/background/bottom-bar synchronization remain in place.
- Source: `student-portal-v213.html`.
- Cloudflare Worker v213 ID: `775b754f-f57a-4131-87aa-f90251978d32`.
- Preview: https://775b754f-biruk-taekwondo-api.biruktesfa8181.workers.dev/portal
- All 10 bindings are inherited from v212. v213 is staged only; production remains v199.
- GitHub Actions now checks theme-variable application, dark-mode styles, Telegram theme-change listener and inline JavaScript syntax.
- Manual Telegram Android light/dark switching remains a release QA requirement.
