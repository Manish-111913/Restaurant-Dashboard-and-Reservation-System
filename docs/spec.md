# Specification — Restaurant Dashboard & Reservation System

This specification consolidates the 13 approved decisions in [`decisions.md`](decisions.md) (D1–D13).
Where this file is shorter, `decisions.md` is authoritative.

## 1. Scope

One web application (modular monolith) with three role portals:

- **Admin:** manages tables, staff, waiter assignments, reservations and bills, and views reports.
- **Waiter:** has read-only access to their assigned tables, plus the related reservations and bills.
- **Customer:** registers, finds available tables, and books, changes and cancels their own reservations.

Restaurant: 20 tables (6 × 2-seat, 10 × 4-seat, 4 × 6-seat = 76 seats) and 5 waiters with 4 tables each. Timezone Asia/Kolkata, currency INR. Reporting month: November 2026 by default; any month can be selected.

## 2. Requirement traceability (brief → decision → verification)

| # | Brief requirement | Decision | Verified by |
|---|---|---|---|
| 1.1 | Login for admin, waiter, customer | D7 | auth integration tests; E2E login per role |
| 1.2 | Admin accesses all data and reports | D7 | authorization tests |
| 1.3 | Waiter accesses only assigned tables + related reservations/bills | D7, D12 | cross-waiter + historical-assignment tests |
| 1.4 | Customer views/manages only own reservations | D7 | cross-customer tests (404) |
| 1.5 | Permissions enforced on the server | D7 rules 16–18 | role (403) and resource (404) tests; SQL-scoped queries |
| 2.1 | Tables with number/name and capacity | D3 | schema; table API tests |
| 2.2 | 4 tables per waiter, 5 waiters | D12 rule 10 | seed data; workload view |
| 2.3 | Assignment can change over time | D12 | assignment-history tests; seeded T04↔T05 swap on 16 Nov |
| 3.1 | Choose date/time/party size; see suitable available tables | D2, D3 | availability tests |
| 3.2 | Book, view, change, cancel reservations | D1–D4 | reservation API tests; E2E booking flow |
| 3.3 | Only tables with enough seats | D3 rule 1 | capacity tests |
| 3.4 | No overlapping confirmed reservations on a table | D1 rule 4, D3 rule 7 | exclusion-constraint tests |
| 3.5 | Two customers booking the same table at nearly the same time | D3, D4 | parallel booking test (exactly one 201) |
| 3.6 | Cancelled reservations don't block availability | D1 rule 5 | cancel-then-rebook test |
| 3.7 | Notify on confirm / change / cancel | D13 | outbox tests; Mailpit |
| 3.8 | Simulated notifications + how to connect a real service | D13 | README section |
| 3.9 | Temporary hold (optional) | D4: not implemented; design documented | README section |
| 4.1 | Bills generated in November 2026 | D5, D6 | seed + report tests |
| 4.2 | Total sales by day, week, waiter, table | D5, D6 | reconciliation tests |
| 4.3 | Count and value of paid, unpaid, voided bills | D5 rule 4 | report tests |
| 4.4 | Reservations per day | D6 rule 8 | report tests |
| 4.5 | Reservation frequency by weekday | D6 rule 9 | report tests |
| 4.6 | Table and waiter details per bill | D5 rule 13 | bills list (admin dashboard) |
| 4.7 | Clear definition of "sales" | D5 rules 1–4 | README |
| 5.x | PostgreSQL schema: users/roles, tables, assignments, reservations, bills, bill items | D9 | `db/migrations` |
| 5.y | SQL/migrations + sample data | D9, D10 | `docker compose up --build` from a clean copy |
| 6.1 | Duplicate reservation requests | D4 idempotency, D3 customer-overlap | idempotency tests |
| 6.2 | Two simultaneous attempts | D3, D4 | concurrency tests |
| 6.3 | Failed database save | D13 rules 10–14 | test-only trigger tests |
| 6.4 | Notification fails after the reservation is saved | D13 rules 1–9 | outbox failure tests; Mailpit stop/start demo |
| 6.5 | Customer changes or cancels | D1 rule 7, D2 rules 6–7, D3 rule 9 | modify/cancel tests |
| 6.6 | Waiter/table assignment change | D12 | assignment tests |
| Sample data | 20 tables, 5 waiters × 4, customers, Nov bills (paid/unpaid/voided), reservations across weekdays (confirmed/cancelled), ≥1 assignment change | D10, D12 rule 16 | seed script |
| Deliverables | App, source, schema, setup + env vars, README, screenshots | D10 | submission checklist |

## 3. Domain rules (summary)

**Reservations** (D1–D4)
- Duration is a setting (default 120 min), stored per reservation as `[starts_at, ends_at)`.
- Open 12:00–23:00 every day, with 30-minute slots. The latest start is closing time minus duration.
- Bookings need at least 30 minutes' notice and can be made up to 60 days ahead.
- Statuses: `CONFIRMED` and `CANCELLED`. The display state (Upcoming / In Progress / Past / Cancelled) is derived.
- PostgreSQL exclusion constraints prevent overlaps per table and per customer, for confirmed reservations only.
- Bookings are a single atomic transaction with an idempotency key. There are no holds.
- A modification keeps the original duration and is all-or-nothing. A reservation can't be modified or cancelled once it has started.

**Tables & assignments** (D3, D12)
- Tables are never deleted, only deactivated. A table can't be deactivated, or have its capacity reduced, while that would invalidate ongoing or future confirmed reservations.
- Assignment history uses half-open `TIMESTAMPTZ` periods, with an exclusion constraint (one waiter per table at a time) and a composite foreign key that enforces the WAITER role. Changes can't be backdated; future scheduling and atomic swaps are supported.
- Active tables always have a waiter from now onwards. Admin changes use row locks and expected versions; stale changes get a 409.

**Bills** (D5)
- New bills are `UNPAID`. The only transitions are `UNPAID → PAID` and `UNPAID → VOIDED`.
- Each bill stores snapshots of its items, a subtotal, the tax rate (default 5%), the tax amount and the total, as `NUMERIC(12,2)`.
- The waiter and table are stored on the bill at issuance. A reservation link is optional.

**Sales** (D5, D6)
- **Net sales** = sum of `subtotal` of PAID bills, by bill issue date (Asia/Kolkata).
- Tax collected and gross collections are reported separately. Status counts and values use gross totals.
- Weeks run Monday–Sunday, cut to the month, labelled by date range, with partial weeks flagged.
- Every day appears, with zero-filled gaps. The weekday report shows the total, the number of occurrences and the average.

**Security** (D7)
- Argon2id password hashing.
- JWT access tokens (15 min) kept in memory. Refresh sessions (7 days) are rotated, stored as hashes, and sent in an HttpOnly, SameSite=Strict cookie scoped to `/api/auth`, with an Origin check.
- Every request reloads the user's status and role from the database.
- HTTP status codes: 401 (not authenticated), 403 (role not allowed), 404 (record inaccessible).

**Reliability** (D13)
- Transactional outbox and in-app notifications, with lease-based claims.
- Five delivery attempts (0 s, 30 s, 1 min, 2 min, 4 min), then `FAILED`, with a manual retry.
- Deadlock and serialization retries (up to 3).
- Centralized error mapping.

## 4. API contract (all under `/api`, JSON; money as decimal strings; timestamps ISO 8601 with offset)

| Method & path | Roles | Notes |
|---|---|---|
| `GET /config` | public | timezone, currency, hours, slot, duration, lead, advance, maxPartySize, taxRate |
| `POST /auth/register` | public | strict body `{email,password,fullName,phone?}` → CUSTOMER; returns access token + sets refresh cookie |
| `POST /auth/login` · `/auth/refresh` · `/auth/logout` · `GET /auth/me` | public / any | refresh rotation, reuse detection |
| `GET /availability?date&time&partySize[&excludeReservationId]` | CUSTOMER, ADMIN | best-fit sorted, `recommended` flag |
| `GET /reservations` · `GET /reservations/:id` | all (scoped) | customer: own; waiter: assignment periods (no email/phone); admin: all |
| `POST /reservations` | CUSTOMER | `Idempotency-Key` header required; 201 / 409 / 422 |
| `PATCH /reservations/:id` | CUSTOMER (own), ADMIN | optional `Idempotency-Key` |
| `POST /reservations/:id/cancel` | CUSTOMER (own), ADMIN | idempotent for already-cancelled |
| `GET /notifications` · `POST /notifications/:id/read` | any (own) | |
| `GET /waiter/tables` | WAITER | current + historical assignments |
| `GET /bills` · `GET /bills/:id` | ADMIN, WAITER (scoped) | filters: month, status, table, waiter |
| `POST /admin/bills` · `/admin/bills/:id/pay` · `/admin/bills/:id/void` | ADMIN | conditional status updates |
| `GET/POST /admin/tables`, `PATCH /admin/tables/:id`, `POST /admin/tables/:id/(deactivate|activate)` | ADMIN | |
| `GET/POST /admin/tables/:id/assignments`, `DELETE /admin/assignments/:id`, `POST /admin/assignments/swap` | ADMIN | `expectedVersion` → 409 when stale |
| `GET/POST /admin/staff`, `POST /admin/staff/:id/(deactivate|activate)` | ADMIN | workload warnings, last-admin guard |
| `GET/PATCH /admin/settings` | ADMIN | duration, tax rate, hours |
| `GET /admin/reports/monthly?year&month` | ADMIN | all dashboard metrics |
| `GET /admin/outbox?status`, `POST /admin/outbox/:id/retry` | ADMIN | |
| `GET /health/live` · `GET /health/ready` | public | readiness checks the database |

## 5. Out of scope (README)

Temporary holds, table combinations, automatic allocation, limits on empty seats, party-size-based durations, holiday calendars, split hours, phone bookings, admin-created reservations, customer bill access, role changes, payment gateway, refunds, partial payments, discounts, split bills, tips, service charges, multi-currency, runtime timezone changes, handover access for incoming waiters, hosted deployment (optional), CSV export (optional).
