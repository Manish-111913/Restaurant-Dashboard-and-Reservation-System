# Decision Log — Restaurant Dashboard & Reservation System

Decisions agreed during brainstorming. Each entry is final unless revisited explicitly.
This file is the source of truth for the specification (`docs/spec.md`, to be written after brainstorming).

Status legend: ✅ Final · 🟡 Proposed · ⏳ Open

| # | Topic | Status |
|---|-------|--------|
| 1 | Reservation duration | ✅ Final |
| 2 | Opening hours & time slots | ✅ Final |
| 3 | Table selection | ✅ Final |
| 4 | Temporary hold & booking transaction | ✅ Final |
| 5 | Sales definition & billing rules | ✅ Final |
| 6 | Reporting periods & counting rules | ✅ Final |
| 7 | Roles, authentication & authorization | ✅ Final |
| 8 | Timezone & currency | ✅ Final |
| 9 | Technology stack | ✅ Final |
| 10 | Deployment & delivery | ✅ Final (GitHub visibility & hosting deferred) |
| 11 | Deadline & development scope | ✅ Final |
| 12 | Waiter assignment history & changes | ✅ Final (added during brainstorming) |
| 13 | Notifications & failure handling | ✅ Final (added during brainstorming) |

**Process note:** the Superpowers plugin is not installed. The equivalent process (spec → plan → TDD → review → verification with evidence) is followed manually. Documentation must not claim the plugin was used.

---

## D1 — Reservation duration ✅

**Decision:** Fixed duration, default 120 minutes, configurable by the admin.

**Rules:**
1. Default reservation duration is 120 minutes; the admin can change it.
2. Every reservation stores its actual start and end timestamps.
3. Time ranges are half-open `[start, end)`, so back-to-back bookings (19:00–21:00 and 21:00–23:00) are allowed.
4. Overlapping **confirmed** reservations on the same table are prevented at the PostgreSQL level (not only in application code).
5. Cancelled reservations do not block table availability.
6. Changing the default duration affects only reservations created after the change.
7. Rescheduling preserves the reservation's original duration and revalidates availability. If rescheduling fails, the original reservation stays unchanged.
8. Cleaning buffer between reservations: 0 minutes.

**Future enhancements (README):** party-size-based durations; tracking guests who overstay.

**Rejected alternatives:** party-size-based duration (more rules and tests, no grading benefit); customer-chosen duration (open to abuse, unrealistic).

---

## D2 — Opening hours, time slots & booking window ✅

**Context:** Today is 2026-12-14, so the November 2026 reporting month is in the past. November data is historical seed data; live booking is tested on future dates.

**Rules:**
1. Open every day, 12:00–23:00 (restaurant timezone), stored as admin settings.
2. Booking start times fall on 30-minute slot boundaries (setting).
3. A reservation must start at or after opening and end at or before closing.
4. The latest valid start is computed, not hardcoded: `closing time − reservation duration` (21:00 with the 120-minute default). When rescheduling, the reservation's own stored duration is used (D1 rule 7), so a reservation created under an older duration setting is validated against its own length.
5. New bookings and rescheduled start times need at least 30 minutes' notice and must be no more than 60 days ahead.
6. Customers may cancel at any time before the reservation starts; the 30-minute notice does not apply to cancellations.
7. Customers cannot reschedule or cancel a reservation that has already started.
8. All timestamps and business-hour validations use **Asia/Kolkata** as the restaurant timezone.
9. Historical November 2026 sample data is inserted by database seed scripts, independently of live booking restrictions (lead time, advance window).
10. All validations run on the backend: slot boundaries, operating hours, duration, lead time, advance window.

**Future enhancements (README):** holiday calendar; special operating hours; split lunch/dinner service.

**Rejected alternatives:** split lunch/dinner hours (more edge cases, no grading benefit); 15-minute slots (more fragmentation, longer time picker).

---

## D3 — Table selection & table integrity ✅

**Availability list**
1. Show every **active** table with capacity ≥ party size and no overlapping confirmed reservation, sorted by capacity ascending, then table number.
2. The first (best-fit) table is labelled "Recommended". It is not automatically selected or reserved.
3. Party size is a positive integer; the maximum is the capacity of the largest active table, computed at request time.
4. Tables are never combined. Larger groups are told to contact the restaurant.
5. Availability responses contain only table number and capacity: no customer names, reservation details or reasons for unavailability.

**Booking conflicts**
6. If the chosen table is taken before the booking is confirmed, the API returns a clear conflict error (HTTP 409) and the client refreshes the availability list. No other table is assigned automatically.
7. Two separate PostgreSQL exclusion constraints on confirmed reservations:
   - **table-level:** no overlapping time ranges on the same table;
   - **customer-level:** no overlapping time ranges for the same customer.
8. Idempotency keys are still used for duplicate requests, independently of the overlap constraints (defence in depth).

**Modifying a reservation**
9. A customer may change date, time, party size and table. All changes are validated (capacity, overlap, booking window from D2) and saved in one transaction. If anything fails, the original reservation is unchanged.

**Admin changes to tables**
10. A table cannot be deactivated while it has ongoing or future confirmed reservations. Past and cancelled reservations do not block deactivation. The admin is shown the blocking reservations.
11. Capacity cannot be reduced below the party size of any ongoing or future confirmed reservation on that table. Increases are always allowed.
12. Reservation create/modify, table deactivation and capacity changes are coordinated with transactions and row-level locks, so concurrent admin and customer actions cannot leave inconsistent data. Design hint: booking transactions lock the table row `FOR SHARE` (bookings don't block each other; the exclusion constraint handles them), while admin table changes lock it `FOR UPDATE` and then re-check reservations.
13. Tables, reservations and bills are never hard-deleted. Deactivation is used instead, so historical references stay valid.

**Future enhancements (README):** table combination for large groups; automatic table allocation; limit on empty seats per booking (e.g. a party of 2 can't take a 6-seater at peak times); advanced seating optimization.

**Rejected alternatives:** automatic assignment only (the brief says customers "see suitable available tables"); silently switching the customer to another table on conflict.

---

## D4 — No temporary hold; single atomic booking transaction ✅

**Rules:**
1. Selecting a table or opening the confirmation dialog creates no hold and does not affect availability.
2. The UI states clearly that a reservation is guaranteed only after the booking is confirmed.
3. One booking transaction handles authorization, idempotency, table-row locking, capacity validation, booking-window validation (D2) and overlap protection (D3).
4. The confirmed reservation and its notification outbox event are saved in the same transaction (transactional outbox).
5. HTTP responses:
   - `201 Created`: new reservation.
   - `409 Conflict`: real booking conflict (table or customer overlap).
   - Repeating a successful request with the same idempotency key returns the original successful result (same reservation, no duplicate).
6. After a conflict, the client refreshes available tables; no other table is assigned automatically.
7. Persisted reservation statuses: **CONFIRMED**, **CANCELLED** only.
8. Display states are derived on read from status + timestamps, with no scheduled status updates:
   - **Cancelled:** status = CANCELLED
   - **Upcoming:** CONFIRMED and now < start
   - **In Progress:** CONFIRMED and start ≤ now < end
   - **Past:** CONFIRMED and now ≥ end ("Past", not "Completed", because attendance is not tracked)
9. No hold states, hold tables or hold-cleanup scheduler.

**Idempotency details (design clarification):**
- Keys are scoped to (authenticated user, operation, key). The same key used by another user or for another operation is unrelated.
- The idempotency record is written inside the operation's transaction. If the transaction rolls back (validation error, 409 conflict, DB failure), no key is stored and the client can safely retry.
- A deterministic fingerprint (hash) of the normalized request body is stored with the key. The same key with a different fingerprint returns `422 Unprocessable Entity`.
- Only successful results are replayed. The original HTTP status and response body are stored and replayed exactly, with no new reservation created, even if the reservation has been changed or cancelled since.
- Two concurrent requests with the same key: the second waits on the unique index until the first commits, then returns the stored result.
- Keys expire after 24 hours. An expired key is treated as a new request, subject to all normal validations (the customer-overlap constraint from D3 still blocks an accidental duplicate booking).

**Future enhancement (README):** temporary holds, covering:
- 5-minute expiry and one active hold per customer;
- overlap protection at the database level covering holds as well as confirmed reservations;
- expired holds released in the booking transaction and by a background job;
- why the job is needed: PostgreSQL constraints cannot depend on the current time, so expired holds must be removed actively;
- when holds become worthwhile: deposits, payment processing or other slow booking steps.

---

## D5 — Sales definition & billing rules ✅

**Sales definition (README must state this verbatim)**
1. **Sales (net sales)** = sum of `subtotal` of **PAID** bills, grouped by bill **issue date** in Asia/Kolkata time.
2. Reports use each bill's **current** status. A late payment for a November bill increases November's sales after the month has ended. This is documented.
3. Reported separately: **net sales** (paid subtotals), **tax collected** (paid tax amounts), **gross collections** (paid totals).
4. Paid / unpaid / voided bill counts and values use **gross** bill totals. The UI labels must make the net vs. gross difference explicit.

**Bill structure**
5. Bill items, subtotal, tax rate, tax amount and gross total are stored.
6. Default tax: 5% GST (fictional configuration). The rate actually applied is stored on every bill.
7. All money is calculated on the backend with exact decimal arithmetic and stored as `NUMERIC(12,2)`. Tax is rounded once per bill, to 2 decimals.
8. Bill items store item name, quantity, unit price and line total as snapshots, independent of later price changes. No menu-management module.

**Status lifecycle**
9. New bills are **UNPAID**. Only `UNPAID → PAID` and `UNPAID → VOIDED` are allowed. PAID and VOIDED are final.
10. PAID requires a payment timestamp; VOIDED requires a void reason and timestamp.
11. Financial details of PAID and VOIDED bills are immutable.
12. Concurrent status changes are protected by atomic conditional updates (`UPDATE … WHERE status = 'UNPAID'`) or row-level locking, so a bill can't be both paid and voided.

**Links to tables, waiters and reservations**
13. Each bill stores the table and waiter at issuance, independent of later waiter-assignment changes.
14. `reservation_id` is optional (walk-ins). When present, the reservation must be CONFIRMED and on the same table as the bill.
15. Cancelling a reservation never voids an associated bill automatically.

**Out of scope (README):** payment gateway integration, refunds, partial payments, discounts, split bills, tips, service charges.

**Rejected alternatives:** grouping by payment date (doesn't match "bills generated in November"); a single total without tax breakdown (GST is not restaurant revenue); floating-point money.

---

## D6 — Reporting periods & counting rules ✅

**Calendar facts (November 2026):** starts Sunday 1 Nov, ends Monday 30 Nov; 5 Sundays, 5 Mondays, 4 of every other weekday.

**Periods**
1. The dashboard defaults to November 2026; reporting queries accept any month and year.
2. Period boundaries are half-open (`[month start, next month start)`), calculated in Asia/Kolkata time and converted to timestamps for queries.
3. Weekly buckets are Monday–Sunday calendar weeks, restricted to the selected month and labelled by actual date range. Partial weeks are flagged. November 2026: `Nov 1` (1 day, partial) · `Nov 2–8` · `Nov 9–15` · `Nov 16–22` · `Nov 23–29` · `Nov 30` (1 day, partial).
4. Each weekly bucket shows its number of days and average daily net sales.
5. Every calendar day of the month appears in daily reports, with zeros for days with no activity. All seven weekdays appear in weekday reports.
6. Averages divide by all applicable calendar days, including days with no activity.

**Reservations**
7. Reservations are reported by their **current scheduled arrival date** (start time, Asia/Kolkata), not creation date.
8. Daily reservation report: confirmed, cancelled and total counts.
9. Weekday frequency: **confirmed only**, showing total, number of occurrences of that weekday in the month, and average per occurrence.
10. A rescheduled reservation is counted once, under its updated date. Reservation history records are never counted.
11. Reports use current statuses and dates, so a past period's reservation counts can change after rescheduling or cancellation. This is documented.

**Integrity**
12. Inactive tables and waiters keep their historical figures; current operational status never filters historical sales.
13. Joins with bill items, reservations and waiter-assignment history must not duplicate bills or inflate totals (aggregate items per bill first; bills use their stored waiter snapshot rather than joining the assignment history).
14. Automated reconciliation tests verify that monthly net sales = sum of daily = sum of weekly = sum of waiter-wise = sum of table-wise net sales. They also verify bill status totals (counts and gross values) and reservation counts.

**Rejected alternatives:** Sunday–Saturday weeks and "days 1–7" buckets (non-standard / not real weeks); counting reservations by creation date.

---

## D7 — Roles, authentication & authorization ✅

**Access matrix**

| Action | Admin | Waiter | Customer |
|---|---|---|---|
| Manage tables, staff, assignments | ✅ | ❌ | ❌ |
| View tables | All | Current + own historical assignments | Available tables only (number, capacity) |
| View reservations | All | Tables during own assignment periods | Own only |
| Create reservation | ❌ | ❌ | ✅ Own |
| Modify / cancel reservation | ✅ Any | ❌ | ✅ Own |
| Create bill, mark paid, void | ✅ | ❌ | ❌ |
| View bills | All | Where stored bill waiter = self | ❌ |
| Reports dashboard | ✅ | ❌ | ❌ |
| Notifications & profile | Own | Own | Own |

**Waiters**
1. Strictly read-only.
2. Bill access: the waiter stored on the bill (D5 rule 13).
3. Reservation access: the reservation's start timestamp falls within that waiter's assignment period for the reservation's table.
4. Waiters see current assignments and their own historical assignments; historical access never depends on current assignments only.
5. Waiters see guest name, party size, reservation times and status. Never customer email, phone or other unnecessary personal data.

**Admins**
6. Can view, modify and cancel any reservation, but cannot create reservations for customers in this version.
7. Admin modifications follow exactly the same business rules as customer operations (capacity, overlap, booking window, started-reservation lock).

**Customers**
8. Access only their own reservations, notifications and profile. No access to bills or reports.

**Accounts**
9. Public registration always creates a CUSTOMER. Strict request validation rejects unexpected fields (e.g. `role`); the role is set on the server.
10. Waiter and admin accounts are created by an existing admin. The first admin is created by seed data / setup script.
11. Roles are immutable in this version.
12. Passwords are hashed with Argon2id or bcrypt. Email uniqueness is case-insensitive. Authentication endpoints are rate-limited.
13. The last active admin cannot be deactivated.

**Sessions & tokens**
14. Short-lived JWT access tokens (15 minutes) plus revocable refresh sessions (7 days), stored server-side as hashes and rotated on use.
15. If refresh tokens are kept in HttpOnly cookies: Secure, SameSite, path-scoped, with CSRF protection. Design hint: keep the access token in memory and send it as a `Bearer` header (not exposed to CSRF), and keep only the refresh token in an HttpOnly `SameSite=Strict` cookie scoped to the refresh endpoint, with an Origin check.
16. Authentication middleware checks the user's **current** account status and role in the database on every request. A deactivated account loses access immediately, even with an unexpired access token. Its refresh sessions are revoked; historical records are kept.

**HTTP semantics**
17. `401`: missing/invalid authentication or deactivated account. `403`: role not allowed. `404`: protected record doesn't exist or isn't accessible to the caller.

**Enforcement**
18. Resource-level authorization is part of the SQL itself for list, detail, update and cancel operations, never only frontend restrictions or filtering after the fetch.

**Required automated tests**
19. Cross-customer access; cross-waiter access; historical assignment permissions; privilege escalation at registration; account deactivation with a live token; unauthorized mutations; admin attempts to bypass business rules.

**Out of scope (README):** phone bookings, admin-created reservations for customers, customer access to bills, role changes.

---

## D12 — Waiter assignment history & changes ✅

(Decided before D8 because D5 and D7 depend on it.)

**Storage & constraints**
1. Separate `waiter_assignments` table: `table_id`, `waiter_id`, `effective_from`, `effective_to` (NULL = open-ended), `created_by`, `created_at`.
2. `TIMESTAMPTZ`, half-open periods `[effective_from, effective_to)`. A PostgreSQL exclusion constraint prevents overlapping assignments per table. The WAITER role is enforced by the database (composite foreign key on `(waiter_id, role)` or equivalent).
3. Open-ended does not mean current. The current assignment is the one where `effective_from ≤ now < coalesce(effective_to, ∞)`.

**Changes**
4. No backdating through the API (effective time ≥ now). Historical assignments come only from controlled seed data.
5. Future-dated assignments are supported without an activation scheduler; the effective assignment is always computed from timestamps.
6. A new assignment inserted before an existing future assignment ends at that future assignment's start, which is kept. Scheduled assignments can be cancelled or replaced in a transaction without leaving coverage gaps.
7. Active tables always have continuous waiter coverage from now onwards. Creating or reactivating an active table includes a valid assignment in the same transaction.
8. Deactivating a table ends its current assignment and cancels its future ones atomically; history is kept.
9. Waiter deactivation is blocked while they have current or future assignments. Assignments must target active waiter accounts. Assignment creation and waiter deactivation use a consistent locking strategy.
10. Four tables per waiter is a guideline: the admin UI shows workload warnings; no hard database limit.
11. Atomic table swaps. Table rows are locked in a consistent order (ascending table ID) to reduce deadlock risk. If either change fails, the whole swap rolls back.

**Concurrency**
12. Assignment changes take an exclusive (`FOR UPDATE`) lock on the table row and include the expected assignment ID / timeline version. A stale change returns `409 Conflict` and never silently overwrites.
13. Bill issuance takes a shared (`FOR SHARE`) lock on the table row, resolves the waiter effective at the issuance timestamp, and stores it on the bill.

**Mid-reservation handovers**
14. Accepted. Reservation visibility follows the assignment at reservation **start**; bill visibility and sales attribution follow the assignment at bill **issuance**.
15. Documented limitation: the incoming waiter cannot see an ongoing reservation that started under the previous waiter. Handover access is a future enhancement.

**Seed data**
16. Table 4 and Table 5 swap between Waiter 1 and Waiter 2 at **2026-11-16 00:00 Asia/Kolkata**, with reservations and bills on both tables before and after the swap.

**Required automated tests**
17. Assignment overlaps; boundary timestamps (exactly at the swap instant); future scheduling; concurrent changes; atomic swap rollback; coverage continuity; deactivation rules; historical authorization; bill attribution; sales reconciliation.

**Rejected alternatives:** date-only assignments (can't express mid-day handovers); hard 4-table limit (breaks with sick days, staff changes); bill follows the reservation's waiter (two attribution rules); blocking handovers that split a reservation (not fully preventable).

---

## D8 — Timezone & currency ✅

**Timezone**
1. Business timezone: Asia/Kolkata. PostgreSQL sessions are explicitly set to UTC.
2. Column types: `TIMESTAMPTZ` for real events; `TIME WITHOUT TIME ZONE` for recurring operating hours; `DATE` for calendar-only fields.
3. Backend date/time calculations use **Luxon** with an explicit zone. Never depend on the server's or customer's machine timezone; never hardcode `+05:30`.
4. Booking requests carry restaurant-local date and time (e.g. `"date": "2026-12-20", "time": "19:00"`), validated strictly and converted on the backend. Responses use ISO 8601 with explicit offsets.
5. The frontend shows all reservation, billing and assignment times in restaurant time with a timezone label, regardless of browser timezone.
6. `RESTAURANT_TIMEZONE` and `RESTAURANT_CURRENCY` are centralized server configuration, validated at startup. Public config is exposed to the frontend; SQL reporting queries use the configured timezone.
7. Timezone and currency are fixed per deployment. Runtime changes and migrating historical data between timezones/currencies are out of scope.
8. "Now" always comes from the server (booking validation, assignment changes, bill issuance, payment recording). Customer device time is never trusted.
9. Reporting boundaries are computed in the restaurant timezone, converted to UTC, and queried as half-open ranges.
10. Implementation hint: the `pg` driver converts `DATE` columns into JavaScript `Date` objects at **machine-local midnight** by default, which shifts dates when the machine timezone differs. Override the `DATE` type parser (OID 1082) to return the raw `YYYY-MM-DD` string.

**Currency**
11. INR only. `NUMERIC(12,2)` for money, `NUMERIC(5,2)` for tax percentages, `INTEGER` for quantities.
12. Backend money calculations use **decimal.js**; report totals are aggregated exactly in PostgreSQL. Authoritative values are never converted to JavaScript floating-point numbers.
13. Money is accepted and returned as decimal strings (e.g. `"1234.50"`). `NUMERIC` values read from PostgreSQL keep exact precision (the `pg` driver returns them as strings; keep it that way).
14. Line totals, subtotal, tax and gross total are calculated only on the backend:
    `line = qty × unit price` → `subtotal = Σ lines` → `tax = round_half_up(subtotal × rate / 100, 2)` → `total = subtotal + tax`.
15. Input validation: positive integer quantities, positive unit prices, valid tax percentages, max 2 decimal places, overflow limits. Invalid input is rejected, never silently rounded.
16. Frontend: Indian digit grouping and INR formatting (`Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' })`). Charts may use numbers for plotting; displayed authoritative totals keep exact decimal strings.

**Required automated tests**
17. Foreign machine timezone (suite runs with e.g. `TZ=America/New_York`); restaurant-local conversion; midnight boundaries; month boundaries (30 Nov → 1 Dec); invalid dates; tax rounding (e.g. ₹10.10 × 5% = ₹0.505 → ₹0.51); decimal precision; monetary overflow; exact financial reconciliation.

**README:** timezone assumptions, currency assumptions, rounding rules, multi-currency excluded.

---

## D9 — Technology stack ✅

**Principle:** use only what the assignment needs. Every dependency must have a clear purpose; popularity is not a reason. Pin compatible versions and commit the npm lockfile.

**Backend:** Node.js 24 LTS · Express 5 · TypeScript · PostgreSQL 17 via `pg` with raw SQL (no ORM) · `node-pg-migrate` with plain `.sql` migrations · Zod (strict) · Argon2id · JWT · Luxon · decimal.js · Helmet · restricted CORS · express-rate-limit · Pino (secrets redacted from logs).

**Frontend:** React · Vite · TypeScript · Tailwind CSS · shadcn/ui · React Router · TanStack Query · React Hook Form + Zod · Recharts.

**Testing & quality:** Vitest · Supertest · Playwright (E2E and deliverable screenshots) · ESLint · Prettier · `tsc --noEmit`. Priorities: database integrity, authorization, concurrency and failure handling.

**PostgreSQL & Docker**
1. PostgreSQL runs only in Docker; no native install required.
2. PostgreSQL 17; the `btree_gist` extension is enabled by a migration (needed for exclusion constraints combining `=` with range overlap).
3. Separate development and test databases in Docker Compose; persistent volume for development data.
4. Test resets can never touch development data. Implementation hint: separate container/port, plus a guard in test setup that refuses to run unless the database name ends in `_test`.
5. Database health checks and service readiness handling (services wait for a healthy database).
6. Integration and concurrency tests use real PostgreSQL. No SQLite, no mocked database.

**Notifications:** Mailpit (Docker) + Nodemailer for SMTP email simulation; PostgreSQL transactional outbox, with no external queue. Delivery and retry policy: D13.

**Architecture:** modular monolith in one repository with npm workspaces:
```
apps/api          Express backend
apps/web          React frontend
packages/shared   Zod request schemas and shared types (no server-only logic or secrets)
db/migrations     plain .sql migrations
db/seed           sample data
docs/             decisions, spec, design, plan, screenshots
```
Development: React and Express run natively with hot reload; PostgreSQL and Mailpit run in Docker. Submission: a complete containerized setup.

**Excluded:** Redis, BullMQ, Kafka, RabbitMQ, WebSockets, ORMs (Prisma/Sequelize/TypeORM), Redux, GraphQL, microservices, Kubernetes, payment gateways.

---

## D10 — Deployment & delivery ✅

**Local setup (primary deliverable)**
1. The whole application runs from a clean project copy with `docker compose up --build`.
2. Docker Compose runs: PostgreSQL 17 (health check) → migrations (one-shot) → initial seed (one-shot) → application → Mailpit (`localhost:8025`).
3. The final application serves the built React frontend and the Express API from the same origin and port (`localhost:8080`), avoiding cross-site cookie and CORS problems.
4. Native React + Express development with Docker-based PostgreSQL and Mailpit remains supported.
5. Readiness conditions: the application does not start serving if the database is unhealthy or migrations/initialization fail.
6. Seeding is idempotent: restarts never duplicate data, overwrite modified records or reset passwords. Implementation hint: record the seed run in a marker table and skip if already applied, rather than upserting over possibly modified rows.
7. Persistent PostgreSQL volume. A separate, explicitly run local **demo reset** command; data is never reset automatically.
8. Multi-stage Docker builds (no dev dependencies shipped); secure environment configuration; PostgreSQL not publicly exposed in the final deployment.
9. Test database: separate container, `_test` name guard (D9), and separate credentials that cannot access the development database.

**Hosted deployment (deferred)**
10. Optional; decided after scope and deadline are known.
11. If done: one same-origin application container + managed PostgreSQL (e.g. Neon). No provider chosen and no external infrastructure created yet.

**Submission**
12. Source code, migrations, seed data, Docker configuration, `.env.example`, README, automated tests, architecture documentation, known limitations.
13. Reproducible screenshots generated by Playwright into `docs/screenshots/`.
14. A 3–5 minute demo video script is written after implementation and testing; the user records the video.
15. The one-command setup is verified from a clean project copy before the submission is considered ready.

**Git & GitHub**
16. Local `git init` inside `ASSIGNMENT/` is allowed once implementation begins.
17. No remote repository, visibility decision, publishing or pushing until the user gives explicit instructions.

**Submission checklist:** source code · Dockerfile + Compose · migrations · fictional seed data · `.env.example` · README · demo credentials · automated test suite · Playwright screenshots · architecture & database docs · business rules & sales definition · concurrency & failure-handling explanations · limitations & future enhancements · demo video (user).

---

## D11 — Deadline & development scope ✅

**Deadline:** today, 14 December 2026. Completing the full scope today is not guaranteed; progress is tracked honestly.

**Execution rules**
1. Goal: a complete working application today, covering everything the assignment explicitly requires.
2. TDD and the agreed architecture still apply; no repeated planning rounds or excessive documentation during implementation.
3. Work is grouped into phases. No approval needed per small task; the user is consulted only for major decisions, blockers or scope changes.
4. Priority areas: database integrity, authentication, authorization, reservation concurrency, idempotency, notification reliability, billing accuracy, reporting correctness.
5. Admin management screens (tables, staff, assignments) are mandatory.
6. Clean, professional, responsive interfaces for all three roles; no time spent on animations or decorative polish.
7. Targeted tests during implementation; full verification at milestones. Database, concurrency, authorization and financial reconciliation tests are never sacrificed.
8. Optional: hosted deployment, CSV export, extra visual polish. GitHub publishing waits for the user's instructions.
9. Mandatory deliverables: Docker setup, migrations, seed data, README, environment documentation, screenshots.
10. Nothing agreed is silently dropped. Anything not completed is reported explicitly with its impact.
11. A clear record of completed and pending work is kept (`docs/progress.md`).

**Phase order**

| Phase | Contents | Priority |
|---|---|---|
| P0 | Project setup, Docker, PostgreSQL, migrations, seed data | Critical |
| P1 | Authentication and role-based authorization | Critical |
| P2 | Tables, waiters, assignment history | Critical |
| P3 | Reservation engine, concurrency, idempotency | Critical |
| P4 | Notifications and failure handling | Critical |
| P5 | Billing and financial calculations | Critical |
| P6 | Dashboard reports and reconciliation | Critical |
| P7 | Customer, admin and waiter interfaces | Critical |
| P8 | Final testing, Docker verification, README, screenshots | Critical |
| P9 | Hosted deployment, extra UI polish | Optional |

---

## D13 — Notifications & failure handling ✅

**Notifications**
1. Events: `RESERVATION_CONFIRMED`, `RESERVATION_CHANGED`, `RESERVATION_CANCELLED`, for both customer and admin actions.
2. One transaction saves: reservation change + in-app notification + email outbox row + idempotency record (where applicable). All commit or all roll back.
3. Outbox rows store a content snapshot taken at the time of the event.
4. The outbox worker runs inside the API process: polls every 2 s; claims rows with `FOR UPDATE SKIP LOCKED`, a unique **claim token** and an expiring **lease**. The SMTP timeout is shorter than the lease. A worker updates a row only if it still owns the claim token.
5. Five total attempts: immediate, then retries after 30 s, 1 min, 2 min, 4 min. After the fifth failure the row is `FAILED`.
6. Admins can manually retry `FAILED` rows: the current-cycle attempt counter resets and the row is requeued; earlier failure details and the lifetime attempt count are kept for audit.
7. At-least-once delivery (duplicates possible, documented). Stable `Message-ID` derived from the outbox ID.
8. Nodemailer → Mailpit (Docker). Failure is demonstrated by stopping/starting Mailpit; no artificial failure flags in production code.
9. Graceful worker shutdown; lease recovery after unexpected process termination.

**Database failures**
10. Any failure rolls back the whole transaction: no partial reservation, notification, outbox or idempotency rows.
11. Write failures are simulated in tests with test-only PostgreSQL triggers; no fault-injection code ships.
12. Deadlocks (`40P01`) and serialization failures (`40001`) retry the whole transaction up to 3 times with bounded jitter, then return 503.
13. Uncertain commit outcomes are resolved by the idempotency mechanism: retrying with the same key never creates a duplicate.
14. Centralized PostgreSQL error translation, HTTP status mapping, request IDs and structured logging. Expected business conflicts → 4xx; unexpected DB errors → 500; database unavailable → 503. Raw SQL errors, credentials and stack traces never reach clients. Error shape: `{ "error": { "code", "message", "requestId", "details?" } }`.

**Required tests:** notification failure after save; retry/backoff; `FAILED` after 5 attempts; manual retry; lease recovery; claim ownership; rollback on failed save; deadlock retry; error mapping.

---

## D14 — Integrations, automation, forecast and UI refresh ✅

Added after v1, at the owner's request. Each option below was the one the owner chose.

**Webhooks**
1. Outgoing, admin-configured endpoints subscribe to event types.
2. Deliveries are written in the business transaction (outbox) and sent by a worker. The worker uses the same claim token, lease, backoff and manual-retry pattern as email (D13).
3. HMAC-SHA256 signature over `timestamp.body`, plus a stable event id for de-duplication. Redirects are not followed, and each call has a timeout.
4. A request-inspector container (`webhook-tester`) is part of Docker Compose, so deliveries can be seen locally.

**Automation**
5. Four preset, toggleable flows with typed config: guest reminder, daily digest, high-load alert, unpaid-bill alert. Not a general workflow builder.
6. Each run is one transaction with an advisory lock. An exactly-once ledger keyed on (flow, subject) prevents repeat actions. Runs that act or fail are logged; empty scheduled runs are not.

**Forecast and AI**
7. A local, explainable forecast is always on:
   - a weighted 8-week weekday × service baseline;
   - a 28-day trend capped at 0.8–1.25;
   - an on-books floor, plus walk-ins;
   - a capacity model of tables × turns;
   - load levels, with the high-load threshold taken from the automation config.
8. Claude briefing (optional), only when `ANTHROPIC_API_KEY` is set:
   - receives aggregated numbers only;
   - responses are cached by input hash;
   - refusals and API errors map to clear 4xx/5xx responses.

**Schema and UI**
9. Tables gain an `area` (Main Hall, Terrace, Garden) for the floor plan and booking filter.
10. New design system: teal and orange palette (checked for colour-vision separation), a sidebar layout, KPI cards with change vs the previous month, a floor plan, and a two-step booking flow with time slots grouped by service. No new UI dependencies.

## D15 — First-admin setup and opt-in demo data ✅

Added at the owner's request: a fresh install should be onboarded from scratch (admin → waiters → tables → customers), with no demo accounts or demo data.

1. **No built-in accounts.** Public registration still creates customers only. The first admin is created at `/setup` (`POST /api/auth/setup`).
2. **Setup is open only while no admin exists.** After that it answers `409` permanently; more admins are added by an admin through Staff.
3. **Setup code.** Creating the first admin needs a code the server prints in its log (`FIRST-RUN SETUP: …`). The code is random per process, or set with `SETUP_CODE` (8+ characters). This stops whoever reaches a new deployment first from claiming it. The code is compared in constant time, ignoring case, spaces and dashes.
4. **Race safety.** The check-and-insert runs in one transaction under a PostgreSQL advisory lock, so parallel attempts create exactly one admin.
5. **Demo data is opt-in.** `SEED_DEMO=false` (the Compose default) makes the seed step load nothing. `SEED_DEMO=true` loads the brief's dataset (20 tables, 5 waiters, November 2026) and its public demo passwords, for local use only. The login page shows demo buttons only when the demo seed has run (`/api/config` → `demoAccounts`).
6. **Empty-state UI.** The admin dashboard shows a getting-started checklist until there is an active waiter, an active table and (since D16) a dish on the menu. Dashboard and bills default to the current month on a fresh install and to November 2026 with demo data. Booking shows "opens soon" when no table is active.

**Deviation to note:** the brief asks for seed data. It is unchanged, but it is now loaded with `SEED_DEMO=true` rather than by default.

## D16 — Dine-in service, menu and simulated QR payment ✅

Added at the owner's request: the system should cover a whole dine-in visit (book → arrive → bill → pay → leave), not only bookings and admin billing. The options were put to the owner and the recommended ones chosen.

1. **Arrival is recorded, not a new status.** `reservations` gains `seated_at`, `left_at` and `no_show_at`; `status` stays `CONFIRMED`/`CANCELLED`, so every existing rule, constraint and report is unchanged. The API derives `serviceState`: `BOOKED`, `SEATED`, `COMPLETED` or `NO_SHOW`. Each change writes an audit row (`SEATED`, `NO_SHOW`, `COMPLETED`).
2. **Service rules.** Check-in from 3 hours before the start until the end; no-show only after the start; "guests left" only after check-in. Once checked in or marked no-show, a booking can't be changed or cancelled (`409 RESERVATION_STARTED`). Admins and the table's waiter can record these; customers can't.
3. **Floor plan follows arrivals.** A booking under way without check-in shows `RESERVED` (guest expected). A checked-in party holds the table until "guests left", at most 6 hours. No-show and left free the table. Only unpaid bills from the last 6 hours show on a table; older unpaid bills stay on the Bills page and in the unpaid-bill alert.
4. **Menu.** New `menu_items` table (name unique ignoring case, category, price > 0, active flag). Admins manage it; waiters read dishes on sale. A bill line from the menu stores `menu_item_id` and a **server-side** price snapshot, so a later price change never alters an issued bill. Dishes are hidden, never deleted.
5. **Waiters bill (changed rule).** The brief had billing as an admin action. Now a waiter can issue a bill for a table assigned to them **right now** (otherwise 404) and only with menu dishes (`403 MENU_ITEMS_ONLY`); admins can still bill any table with free-text lines. A visit has at most one open bill (`409 BILL_ALREADY_OPEN`); a no-show can't be billed. Waiters can mark their own bills paid by cash or card; only admins void.
6. **Customers see their bills (changed rule).** Previously customers had no bill access. Now they see bills linked to their own reservations (others return 404), and get "Your bill is ready" and "Payment received" notifications (in-app and email outbox).
7. **QR payment, simulated.** Each unpaid bill carries a pay link `/pay/<id>.<sig>`, where `sig` is an HMAC of the bill id with a key derived from `JWT_ACCESS_SECRET`. No token is stored, links can't be forged or redirected to another bill, and only the bill number, table, items and totals are shown. `GET/POST /api/pay/:token` are public and rate-limited. Paying is a conditional update, so concurrent payments record one `PAID` with `payment_method = QR`; a voided bill returns `409 BILL_VOIDED`. **No payment provider is connected and no money moves**; the page says so. Bills gain `payment_method` (`CASH`, `CARD`, `QR`), set only on paid bills.
8. **QR code library.** `qrcode-generator` (MIT, no dependencies) renders the code as SVG in the browser. The link uses the address the staff browser is on, so a phone needs the computer's LAN address (and that address in `APP_ORIGIN` for staff sign-in).
9. **Less technical navigation.** Automations, Webhooks and Email outbox moved under Settings › Advanced; old URLs redirect. The waiter's home is now _Today's service_.

**Changed agreed rules (deviations to note):** waiters can issue bills and mark them paid (5); customers can read bills for their own visits (6); a booking can't be changed once the guest is checked in (2). Tests that asserted the old rules were updated to the new ones: customer bill list is now 200 and empty instead of 403, and the floor shows a started-but-not-arrived booking as `RESERVED`.

**Verification:** `test/dinein/dinein.test.ts` (13 tests, incl. 5 concurrent QR payments → paid once and counted once in the report); `onboarding.spec.ts` runs a full visit on an empty database, including the pay page on a phone-sized screen.
