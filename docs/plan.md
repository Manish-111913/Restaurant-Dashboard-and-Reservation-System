# Implementation Plan

Phases follow D11. Each phase: write tests first (RED) → implement (GREEN) → tidy (REFACTOR) → run the phase's tests → record evidence in [`progress.md`](progress.md).
Integration tests run against the real PostgreSQL test container (`restaurant_test`, port 55433).

| Phase | Deliverables | Key files | Tests (must pass before moving on) |
|---|---|---|---|
| **P0 Setup** | git repo, npm workspaces, Docker Compose (db, db-test, mailpit), node-pg-migrate SQL migrations, test harness with `_test` guard | `package.json`, `docker-compose.yml`, `db/migrations/*.sql`, `apps/api/test/setup/*` | migrations apply on a clean test DB; `_test` guard refuses other DB names |
| **P0b Schema** | full schema: users (+ `(id, role)` unique), refresh_sessions, settings, dining_tables, waiter_assignments (exclusion + role FK), reservations (2 exclusion constraints), reservation_events, notifications, email_outbox, email_delivery_attempts, idempotency_keys, bills (+ immutability triggers), bill_items, seed_runs | `db/migrations/…_init.sql` | DB-level tests: overlapping reservations rejected (table & customer), back-to-back allowed, cancelled ignored; overlapping assignments rejected; non-waiter assignment rejected; paid bill immutable |
| **P1 Auth** | config validation, pool (UTC session, DATE parser), tx helper with retry, error mapping, argon2id, JWT, refresh rotation, middleware, rate limit | `apps/api/src/{config,db,lib,auth}` | register ignores/rejects `role`; case-insensitive email; login; refresh rotation + reuse detection; deactivated user loses access with live token; 401/403/404 semantics |
| **P2 Tables & assignments** | table CRUD (no delete), deactivate/activate, capacity guard, assignment insert/schedule/cancel/swap with version checks, staff management, workload | `src/modules/{tables,assignments,staff}` | boundary timestamps, future scheduling, insert-before-future, swap rollback, stale version 409, deactivation guards, last-admin guard |
| **P3 Reservations** | time rules (Luxon), availability, create/modify/cancel, idempotency, display state | `src/lib/time.ts`, `src/modules/reservations`, `src/lib/idempotency.ts` | booking window (lead, advance, slot, hours, latest start); capacity; parallel booking → exactly one 201; idempotent replay; key reuse 422; concurrent same key; modify all-or-nothing; cancel frees slot; started lock; foreign `TZ` |
| **P4 Notifications** | in-app notifications, outbox worker (claim token, lease, backoff, FAILED), mailer, admin retry, graceful stop | `src/modules/notifications` | failure after save keeps reservation; backoff schedule; FAILED after 5; manual retry; lease recovery; stale claim can't overwrite; failed-save trigger rollback; deadlock retry |
| **P5 Billing** | money (decimal.js), create bill (waiter at issuance, FOR SHARE), pay/void conditional updates, scoped listing | `src/lib/money.ts`, `src/modules/bills` | rounding (₹10.10 → ₹0.51), overflow/precision rejects, transitions, concurrent pay vs void, waiter attribution across swap, waiter scoping |
| **P6 Reports** | monthly report SQL (daily/weekly/waiter/table/status/reservations/weekday) | `src/modules/reports` | reconciliation (monthly = Σdaily = Σweekly = Σwaiter = Σtable), status totals, zero-fill, Nov 2026 week buckets, weekday occurrences |
| **P0c Seed** | idempotent seed (marker table), demo reset command | `apps/api/src/seed/*` | seed twice → no duplicates; ≥1 assignment change; paid/unpaid/voided present |
| **P7 Frontend** | React app: auth, customer booking flow, my reservations, notifications; waiter portal; admin dashboard + management screens | `apps/web/src/**` | typecheck + build; E2E in P8 |
| **P8 Delivery** | Dockerfile (multi-stage), full Compose (migrate → seed → app), README, `.env.example`, Playwright E2E + screenshots, clean-copy verification | `Dockerfile`, `docker-compose.yml`, `README.md`, `apps/e2e` | `docker compose up --build` from a clean copy; Playwright flows pass; screenshots produced |
| P9 (optional) | hosted demo, polish | — | — |

Cut order if time runs out (D11): optional P9 → visual polish → E2E breadth (screenshots stay mandatory). P0–P6 are never cut.
