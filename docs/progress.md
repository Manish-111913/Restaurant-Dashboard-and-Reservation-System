# Progress record

Deadline: 14 December 2026. Status as of submission (updated after the D14, D15 and D16 additions).

## Completed and verified

| Phase | Scope | Verification |
|---|---|---|
| P0 Setup | npm workspaces, Docker Compose (db, isolated db-test, Mailpit), SQL migrations, test harness with `_test` guard | migrations apply on a clean DB |
| P0b Schema | Full schema: exclusion constraints (tables, customers, assignments), role FKs, bill immutability triggers, CHECKs | `test/db/schema.test.ts` (13 tests) |
| P1 Auth | Config validation, Argon2id, JWT + rotating refresh sessions, Origin check, rate limit, live account-status check | `test/auth/auth.test.ts` (10) |
| P2 Tables & assignments | Table CRUD (no delete), deactivate/activate guards, assignment history, scheduling, cancel, atomic swap, version checks, staff | `test/tables/tables-assignments.test.ts` (17) |
| P3 Reservations | Booking rules, availability, create/modify/cancel, idempotency, concurrency, role scoping | `test/reservations/reservations.test.ts` (28) |
| P4 Notifications | In-app notifications, transactional outbox, worker with lease/claim token/backoff, FAILED + manual retry | `test/notifications/outbox.test.ts` (11); manual Mailpit outage check on Docker |
| P5 Billing | Exact decimals, half-up GST, waiter snapshot, pay/void transitions | `test/bills/bills.test.ts` |
| P6 Reports | Monthly report (daily/weekly/waiter/table/status/reservations/weekday) with reconciliation | `test/reports/reports.test.ts` (19 with bills) |
| P0c Seed | Idempotent fictional seed incl. Nov 16 swap and a late-paid bill; reset command | `test/seed/seed.test.ts` (4) |
| P7 Frontend | Customer, waiter and admin UIs incl. all admin management screens | `tsc` + `vite build`; Playwright |
| P10 Integrations & UI (D14) | Webhooks (outbox, HMAC, retries, inspector), 4 automation flows with exactly-once ledger, next-week load forecast + optional Claude briefing, floor plan, day availability, table areas, report extras, insights seed; new design system across all screens | `test/webhooks` (9), `test/automation` (7), `test/insights` (7), `test/floor` (6) + seed extras; 3/3 E2E on Docker incl. a live webhook delivery to the inspector; screenshots regenerated |
| P11 First-run setup (D15) | No built-in accounts: one-time `/setup` for the first admin (setup code from the server log, advisory lock, closed once an admin exists); demo data opt-in via `SEED_DEMO`; getting-started checklist; empty-state defaults; `reset --empty` | `test/auth/setup.test.ts` (9) incl. 6 concurrent attempts → one admin and every admin screen on an empty DB; `onboarding.spec.ts` passed on Docker with an empty DB (setup → waiter → tables → customer books → waiter sees it → bill → dashboard) |
| P12 Dine-in service (D16) | Check-in / no-show / guests left with audit; floor plan follows arrivals; menu; waiters bill their current tables from the menu; one open bill per visit; customers see their own bills with notifications; signed pay link + QR code; simulated QR payment safe under concurrency; cash/card by staff; Settings › Advanced for automations, webhooks and email outbox; waiter _Today's service_ screen; floor plan redrawn as rooms of tables with chairs, plus a searchable, filterable reservations panel | `test/dinein/dinein.test.ts` (13) + updated bills/floor/seed tests; `onboarding.spec.ts` passed on Docker with an empty DB (setup → staff → tables → menu → booking → check-in → bill with QR → pay on phone-sized page → guests left → customer sees paid bill → dashboard); 7/7 demo E2E |
| P8 Delivery | Multi-stage Dockerfile, Compose (migrate → seed → app), `.env.example`, ESLint + Prettier, Playwright E2E + screenshots, README, demo script | clean copy (`git archive HEAD`) → `docker compose up --build` → healthy; 3/3 E2E pass against it; booking emails arrive in Mailpit |

Totals at submission:
- API: **157/157 tests passing** (14 files).
- E2E, demo data: **7/7 passing** against the Docker build (3 flow tests + 4 full-stack admin action tests); the onboarding spec skips in this mode.
- E2E, fresh install: **onboarding.spec.ts passing** against the Docker build with an empty database (the 7 demo specs skip in this mode). Every backend endpoint used by the UI is called from a screen; `GET /reservations/:id` is the only API route without a UI caller (the screens use the list endpoint).
- AI briefing: tested with a fake model only. No live Claude call was made, because no key was configured.
- `typecheck`, `lint` and `format:check` are clean.

## Not done / pending (with impact)

| Item | Status | Impact |
|---|---|---|
| GitHub repository and push | Pending the owner's instructions (no remote created) | None on functionality |
| Hosted deployment (P9, optional) | Pending the owner's instructions | Reviewers run it locally with one Docker command |
| Demo video | To be recorded by the owner using `docs/demo-script.md` | — |
| Temporary holds, holidays, refunds, table combining, password reset | Out of scope by decision (documented in README §17) | Documented limitations |

## Deviations from the plan (documented in README §17)

- **Seed location:** the seed code is in `apps/api/src/seed/` instead of `db/seed/`, because it needs Argon2 and the database pool. `db/seed/` is unused.
- **UI components:** shadcn/ui-style components were written by hand (`apps/web/src/components/ui.tsx`) instead of generated by the shadcn CLI. This avoids extra Radix dependencies.
- **E2E location:** the Playwright tests are in `apps/web/e2e/` rather than `apps/e2e/`.
- **Demo data opt-in (D15):** a plain `docker compose up` starts an empty restaurant; the brief's seed data loads with `SEED_DEMO=true`.
- **Dine-in service (D16):** waiters bill their own tables and customers see their own bills, both changes to the agreed rules; the QR payment is simulated.
- **Additions:** optional SMTP TLS/auth settings (`SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`) were added so a real provider can be connected by configuration alone.
