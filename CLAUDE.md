# LamViec360 Employer / Company Web — CLAUDE.md

This is the employer-side web app.
- **Stack:** Next.js 16.4.6 (App Router, Turbopack), React 19, plain JS (JSX), Tailwind v4, pnpm. Runs on port 3002. Same versions as the jobseeker app.
- **Backend:** `../lamviec360_backend`, company app on port 8002 at `/api/v1/company`.
- **Specs:** `../docs/specifications/` (FSD-001, FSD-003, FSD-004).
- **Bug backlog:** `../docs/architecture/CODEBASE_ANALYSIS.md`.

## Commands
- `pnpm dev` / `pnpm start` (port 3002), `pnpm build`.
- `pnpm lint` runs `eslint .` (flat config `eslint.config.mjs`, `eslint-config-next`). It currently reports ~60 errors from React Compiler rules (mostly `set-state-in-effect`) in existing code, as in the jobseeker app; the build does not run lint.
- `Dockerfile` (node:20-alpine). `docker-compose.dev.yml` pulls the `naveenkumar1137/company_lamviec360` image; `docker-compose.local.yml` runs the dev server with a bind mount.

## Structure
- **`app/(employer)/`** — public and auth pages:
  - Landing: `/` and `/employers` both render `employers/EmployersClient.jsx`. Its sections (Hero, Solutions, HowHiringWorks, DashboardPreview, CandidateDiscovery, Benefits, Events, Testimonials, FinalCTA) are static copy in the component files, as are `/pricing` and `/employer-resources`.
  - Other pages: `/pricing`, `/employer-resources`, `/company-register`, `/company-verify-email`, `/company-pending-approval`, `/employer-login`, `/employee-activation`, forgot/reset password. The forgot and reset routes each have an `employer-*` alias.
- **`app/company/`** — the workspace, wrapped by `components/company/CompanyShell.jsx`:
  - `overview`
  - `jobs` (`new`, `[id]` → `JobFormClient.jsx`)
  - `candidates` (the ATS: board, table and speed-review views; drawers and modals in `candidates/components/*`)
  - `talent`, `messages`, `notifications`, `profile`, `team`, `roles`, `billing`, `support`
  - `settings/{security,account,notifications,privacy,pipeline-stages,comms-templates}`
- **`components/`:** `ds/*` (design system; same set as the jobseeker app plus SearchableSelect), `company/*` (CompanyShell, RequirePermission, StatusBadge), `layout/*`, `marketing/*` (EmployerEventsSection, Testimonials).

## Data, API and auth
- **API client:** `lib/api/client.js` (`apiRequest`), a copy of the jobseeker client. It treats `{success:false}` as an error, includes the `loc` field from `detail[]` errors, and on a failed refresh redirects to `/employer-login`.
- **Endpoint wrappers:** `lib/api/companyApi.js` (profile, dashboard, jobs, applicants/ATS, talent, team, templates, notifications, messages, data-retention, public) and `lib/api/companyAuth.js`. `seekerApi.js` and `seekerAuth.js` in this app are dead code.
- **State:** `lib/companyStore.js` (~3k lines) is localStorage-backed and broadcasts changes through the `lv360-store` event.
- **Login:** `beginLogin()` calls `/auth/login/initiate`, which either returns a `session_token` and moves to the OTP step (`completeLogin()` → `/auth/login/verify-otp`) or logs in directly. If `approval_status` is pending, the user is sent to `/company-pending-approval`.
- **Permissions:**
  - Keys are defined in `lib/companyRoles.js`: `overview.view`, `jobs.view/manage`, `candidates.view/manage/notes/documents`, `talent.search`, `team.manage`, `settings.manage`, `billing.manage`.
  - Roles: `company_admin`, `recruiter`, `viewer`.
  - Check permissions with `can(role, action)` from the store, and gate whole pages with `<RequirePermission>`.
- **i18n:** `utils/lang.js`, using `t(lang, "English key")` with `locales/{en,vn}.json`. Many lists use an inline `lang === "VI" ? [...] : [...]` instead.
- **Env:** `config/index.js`, same scheme as the jobseeker app but with `*_SEEKER_URL`. Storage keys follow `lv360_<stage>_company_*`.

## Adding a feature
- **List or detail page:** copy `app/company/candidates/` — a main Client plus `components/` containing Constants, Filters, Header, Table/Board and modals.
- **Settings form:** copy `app/company/settings/notifications/page.jsx` + `settings/components/SettingsSectionShell.jsx` + `settings/tabs/NotificationsTab.jsx`.
- Always wrap the page in `<RequirePermission>`, add the API call to `companyApi.js`, and add a sidebar entry in `CompanyShell.jsx`, filtered by permission.

## Gotchas
- Logged-out users are not redirected away from `/company/*`. Overview, candidates, talent, notifications and support pages have no `RequirePermission`; only the sidebar is filtered.
- Mock and offline login paths exist: `completeLogin` accepts `"mock_token"`, and `beginLogin` falls back to a cached team member when the API fails. The backend's `dev_otp` is displayed and stored in `localStorage`.
- `saveSettings` and `setPlan` swallow backend errors and still show "saved". The plan tier is sent through `PUT /profile`.
- `public/uploads/resumes/*.pdf` contains real CVs that are served publicly. Do not add files there.
- The employer Events section shows only real events from Super Admin → Events Widget, with an empty state when there are none.
- `lib/api/client.js`, storage, config, `components/ds` and lang are copy-pasted from `../lamviec360_jobseeker_web`. Fix bugs in both apps.
