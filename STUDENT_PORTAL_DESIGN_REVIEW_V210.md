# Student Portal Premium UX Benchmark and v210 Redesign

Review date: 18 December 2026

## Benchmark scope

This is a curated design-reference review, not a measured popularity ranking. Ten Telegram Mini App projects or templates were reviewed for patterns relevant to a student-facing sports academy:

| Reference | Useful pattern to borrow |
|---|---|
| TON Talents | Student/teacher education workflows brought into a Telegram Mini App. |
| Course Center | Course and lesson access that remains inside Telegram, with progress preserved. |
| SpeakApp | A guided next step, short learning modes, and progress that encourages students to return. |
| Shipager | Clear course/module structure, saved material, and progress tracking. |
| Lingua Teacher | A focused EdTech experience that makes practice feel lightweight. |
| Fitness Club template | Timetable, class details and booking, membership, and personal profile in one flow. |
| Tati Heels | Schedule, class bookings, passes, and payment status as connected tasks. |
| Tez Food Delivery | Categorized content, compact cards, persistent primary action, and visible transaction state. |
| EdChess | A polished Telegram Mini App visual/interaction reference. |
| Yuzefa | Clear progress and reward panels; use the progress-card pattern only, not game mechanics. |

Sources:
- TON Talents: https://said.com.ua/project1
- Course Center: https://mushtrenko.com/projects/course-center
- SpeakApp: https://www.valto.design/cases/speakapp/
- Shipager: https://sparkstudio.kz/projects/shipager?lang=en
- Lingua Teacher: https://kruto.agency/cases/lingua-teacher
- Fitness Club template: https://build-mini.app/en/guides/telegram-mini-app-examples
- Tati Heels: https://dribbble.com/shots/27878105-Tati-Heels-Dance-Booking-Telegram-Mini-App-UX-UI
- Tez Food Delivery: https://nuqta.tj/en/work/telegram-bot
- EdChess: https://dribbble.com/shots/24700933-Telegram-Mini-App-UI-UX-New-Design-EdChess
- Yuzefa: https://dribbble.com/shots/26208961-Yuzefa-Telegram-Mini-App-TMA

Telegram's own guidance was treated as the primary platform standard: mobile-first responsive layouts, familiar interactive controls, smooth but restrained motion, accessible labels, dynamic theme support, and safe-area handling. References: https://core.telegram.org/bots/webapps

## What changed in Worker v210

Built from the exact staged Worker v209 source returned by the Worker Version API. No older production source was used as the baseline.

### Student login
- Removed the large duplicated welcome/benefits panel from the sign-in state so the sign-in form is immediately visible.
- Reworked the brand strip into a compact navy-and-gold academy header.
- Tightened spacing and clarified the heading, helper text, Student ID field, and PIN field.
- Added accessible labels and autocomplete hints to the Student ID and PIN controls.
- Added a show/hide PIN control with an accessible pressed state.
- Kept the existing account activation route and academy Telegram registration link.

### Student dashboard
- Restored the four-item Home, Profile, Fees, and Exams navigation as a persistent mobile bottom bar.
- Kept a vertical navigation layout for wider screens.
- Added Telegram safe-area insets so bottom navigation does not collide with Telegram or device controls.
- Reused the existing student, membership, payment, belt, and exam data flows. No demo student data or fake attendance data was added.

### Telegram integration
- Uses Telegram theme CSS variables for page, card, text, hint, border, and secondary colors.
- Updates Telegram's native header, background, and bottom-bar colors from the active theme.
- Listens for Telegram's theme-changed event.
- Adds viewport-fit support for edge-to-edge safe-area handling.
- Preserves the signed Telegram init-data auto-login path and the Student ID/PIN fallback.

## Release state

- Base: staged Worker v209, ID `91726a8c-eb2c-4c33-ad7d-e641828e9159`.
- New stage: Worker v210, ID `882cd068-18ca-4c13-9a00-f0b219db6ac6`.
- Version URL: https://882cd068-biruk-taekwondo-api.biruktesfa8181.workers.dev
- Student portal path: `/portal`.
- Rate-limit and secret-text bindings were carried forward from the latest uploaded version.
- Production continues to route 100% traffic to Worker v199. v210 is staged only; no production deployment was made.

## Required manual QA before release

- [ ] Open the v210 `/portal` page in Telegram Android and a mobile browser.
- [ ] Confirm the login screen is compact and Student ID, PIN, Login, and account activation are easy to reach without scrolling through a redundant welcome card.
- [ ] Confirm Show/Hide PIN toggles visibility and does not change the PIN value.
- [ ] Test invalid Student ID/PIN and confirm readable inline feedback.
- [ ] Test first-time PIN setup with a dedicated test student record and the already-registered phone number.
- [ ] Test Telegram auto-login using a dedicated Telegram test account whose student link is already verified.
- [ ] Confirm a Telegram theme switch updates the native header/background and portal colors without unreadable text.
- [ ] Confirm the bottom navigation remains visible above Telegram/device safe areas on small Android devices.
- [ ] Open Home, Profile, Fees, and Exams and confirm each tab still loads the existing live data.
- [ ] Confirm fee status and receipt submission still use the existing student endpoints.
- [ ] Confirm exam results and belt details still show the student's real records.
- [ ] Confirm refresh and logout continue to work.
- [ ] Test portrait/landscape or viewport resizing, keyboard-open state, and a reduced-motion preference.
- [ ] Confirm the app does not display fake attendance or invented student/payment values.
- [ ] Confirm v210 remains staged until all manual checks pass and release approval is given.

Code/source validation checked the v210 module, the embedded portal markup, required redesign markers, the PIN toggle ID, and preservation of the existing Telegram auto-login, payment, and exam flows. A rendered Telegram client session with authenticated student data has not yet been verified from this environment.
