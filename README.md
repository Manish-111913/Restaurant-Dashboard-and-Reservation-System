# Saffron Table: Restaurant Dashboard & Reservation System

A full-stack system for running a restaurant's tables, from the online booking to the paid bill.

- **Customers** register, book a table, change or cancel it, and pay their bill from their phone.
- **Waiters** see only their own tables. They check guests in as they arrive, bill them from the menu and show a QR code the guest scans to pay.
- **Administrators** manage tables, staff, waiter assignments and the menu, and review a monthly sales dashboard.

The app starts **empty**. There are no built-in accounts and no sample records: you create the first administrator, then add waiters, tables and dishes, and customers register themselves.

Also included:

- **Live floor plan:** every table drawn with its chairs and coloured by status, beside today's reservations.
- **Next-week load forecast:** an explainable model built from the restaurant's own history, with an optional AI briefing written by Gemini.
- **Four automation flows:** guest reminder, daily digest, high-load alert and unpaid-bill alert.
- **Signed webhooks:** reservation, bill and forecast events, delivered through a retrying outbox.

![Admin dashboard](docs/screenshots/06-admin-dashboard.png)

---

## Contents

1. [Quick start](#1-quick-start)
2. [First run: from an empty restaurant to the first booking](#2-first-run-from-an-empty-restaurant-to-the-first-booking)
3. [The setup code, in plain words](#3-the-setup-code-in-plain-words)
4. [What each role can do](#4-what-each-role-can-do)
5. [Dine-in service and QR payment](#5-dine-in-service-and-qr-payment)
6. [Key business rules](#6-key-business-rules)
7. [Reliability: how each failure case is handled](#7-reliability-how-each-failure-case-is-handled)
8. [Definition of "sales" and reporting rules](#8-definition-of-sales-and-reporting-rules)
9. [Time, currency and rounding](#9-time-currency-and-rounding)
10. [Security](#10-security)
11. [Notifications and connecting a real email service](#11-notifications-and-connecting-a-real-email-service)
12. [Webhooks, automations and the load forecast](#12-webhooks-automations-and-the-load-forecast)
13. [Architecture](#13-architecture)
14. [Local development without Docker](#14-local-development-without-docker)
15. [Environment variables](#15-environment-variables)
16. [Tests](#16-tests)
17. [Screenshots](#17-screenshots)
18. [Limitations, deviations and future work](#18-limitations-deviations-and-future-work)

---

## 1. Quick start

Requirements: Docker Desktop (or Docker Engine with Compose v2). Nothing else.

```bash
docker compose up --build
```

| URL                                                          | What                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------- |
| http://localhost:8080                                        | The application (UI and API on the same address)        |
| http://localhost:8025                                        | Mailpit: catches every email the app sends              |
| http://localhost:8090/s/5af7f0a8-7ab1-4d2e-9c3a-5e1f00d1ab1e | Webhook inspector: shows webhook requests the app sends |

Compose starts `db` (PostgreSQL 17) → `migrate` (creates the schema) → `seed` (loads nothing by default) → `app`, plus `mailpit` and `webhooks`, a local request inspector ([tarampampam/webhook-tester](https://github.com/tarampampam/webhook-tester)).

Then follow [section 2](#2-first-run-from-an-empty-restaurant-to-the-first-booking) to create the first admin.

**Useful commands:**

- **Stop:** `docker compose down`. Your data is kept.
- **Start over with an empty restaurant:** `docker compose down -v && docker compose up --build`. The `-v` deletes the database, so every account and record is gone.
- **Empty the database while the app is running:** `docker compose run --rm app node apps/api/dist/scripts/reset.js --yes --empty`

Ports 8080, 8025, 8090, 1025 and 55432 (PostgreSQL, bound to 127.0.0.1) must be free.

> The Compose file contains built-in secrets so the app runs locally with one command. They are for local use only: in production the app refuses to start with them unless `ALLOW_INSECURE_DEMO_SECRETS=true`, which Compose sets for local use. A hosted deployment must set its own long random `JWT_ACCESS_SECRET` and `REFRESH_TOKEN_PEPPER` and `ALLOW_INSECURE_DEMO_SECRETS=false`.

## 2. First run: from an empty restaurant to the first booking

1. **Find the setup code.** When no admin exists, the app prints a code in its log:

   ```bash
   docker compose logs app        # look for the line starting with "FIRST-RUN SETUP"
   ```

   ```
   FIRST-RUN SETUP: no admin account exists. Open /setup in the app and enter the setup code: 7F3A-91C2-D04E (generated for this process; set SETUP_CODE to fix it)
   ```

   Section 3 explains why this code exists.

2. **Create the admin.** Open http://localhost:8080. It sends you to **/setup**. Enter the code, your name, email and a password (8+ characters). This creates the **administrator** account and signs you in.
3. **Follow the Getting started checklist** on the dashboard. It stays until the restaurant can take bookings:
   - **Staff → Add staff member:** create each **waiter** with an email and a starting password. Waiters sign in with these; they can't register themselves.
   - **Tables & waiters → Add table:** number, seats, area, and the waiter who serves it.
   - **Menu → Add dish:** name, category and price. Waiters bill from this menu.
   - **Settings** (optional): reservation length and GST rate.
4. **Customers** create their own account at http://localhost:8080/register and book a table.
5. **The waiter** signs in and sees today's guests on _Today's service_, ready to check them in (section 5).

Public registration only ever creates **customer** accounts. Waiters and further admins are created by an admin under **Staff**.

## 3. The setup code, in plain words

**The problem.** A brand-new installation has no administrator, and the administrator controls everything: staff, tables, bills and sales figures. If the first-admin page were open to anyone, whoever opened the app first could make themselves the owner. On a computer that is only yours this hardly matters, but once the app is on the internet, a stranger could get there before you.

**The solution.** When the app starts without an admin, it creates a one-time code and prints it **only in the server log**. Only the person running the server can read that log. The /setup page asks for this code, so only that person can create the first admin. A new Wi-Fi router works the same way: its admin password is printed on a sticker on the box, so only the person holding the router can set it up.

**After that, the code is useless.** As soon as the first admin exists, /setup is closed for good, with or without the code. New admins are added by an existing admin under **Staff**.

**In practice:**

- If you don't set anything, the code is random and changes every time the app restarts. Read the current one with `docker compose logs app`.
- To choose your own code, set `SETUP_CODE` in `.env` (at least 8 characters).
- Typing it is forgiving: capital or small letters, spaces and dashes don't matter.

**Technical details:**

- `POST /api/auth/setup` works only while no admin exists; afterwards it returns `409`.
- The code is compared in constant time.
- Two people submitting at the same moment can't both become admin: the check and the insert run under a PostgreSQL advisory lock, and a test with 6 parallel requests creates exactly one admin.
- The endpoint is rate-limited like login and checks the browser's Origin.

## 4. What each role can do

| Action                                                              | Admin                                 | Waiter                                        | Customer                              |
| ------------------------------------------------------------------- | ------------------------------------- | --------------------------------------------- | ------------------------------------- |
| Manage tables, staff, waiter assignments                            | ✅                                    | —                                             | —                                     |
| View tables                                                         | all                                   | current and own past assignments              | available tables only (number, seats) |
| View reservations                                                   | all                                   | their tables, during their assignment periods | own                                   |
| Create reservation                                                  | —                                     | —                                             | ✅ own                                |
| Change / cancel reservation (until the guest is checked in)         | ✅ any                                | —                                             | ✅ own                                |
| Check guests in, mark no-show, mark guests left                     | ✅                                    | their current tables                          | —                                     |
| Menu                                                                | ✅ manage                             | read (dishes on sale)                         | —                                     |
| Create bill                                                         | ✅ any table, menu or free-text lines | their current tables, menu dishes only        | —                                     |
| Mark bill paid (cash / card)                                        | ✅                                    | bills where they are the stored waiter        | —                                     |
| Pay a bill by QR code (simulated)                                   | —                                     | —                                             | ✅ anyone holding the bill's pay link |
| Void bill                                                           | ✅                                    | —                                             | —                                     |
| View bills                                                          | all                                   | bills where they are the stored waiter        | bills for their own reservations      |
| Monthly dashboard                                                   | ✅                                    | —                                             | —                                     |
| Floor plan (live table status)                                      | all                                   | their current tables                          | —                                     |
| Insights; automations, webhooks, email outbox (Settings › Advanced) | ✅                                    | —                                             | —                                     |

Permissions are enforced on the server, inside the SQL queries themselves; the UI only hides what you can't use. A record you can't access returns `404`, not `403`, so its existence isn't revealed. Waiters never see customer email addresses or phone numbers.

**Admin screens:**

- **Dashboard:** monthly KPIs with the change from the previous month, daily sales, top-selling dishes, a weekday × time heatmap, sales by week, waiter and table, reservations by day, busiest weekdays, and today's reservations.
- **Floor plan:** each area drawn as a room. Tables appear from above with their chairs, a coloured status edge and name tag (available, reserved, seated, available soon, billed) and the current or next guest. Beside it, today's reservations with search, Expected / Seated filters and lunch and dinner lists; selecting a booking opens its table.
- **Insights:** next week's load forecast, recommendations, kitchen prep list, optional AI briefing.
- **Reservations.**
- **Bills:** issue from the menu (or with free-text lines), mark paid by cash or card, void. Each open bill shows its QR code.
- **Tables & waiters:** create, edit (including area), deactivate / activate, reassign now or at a scheduled time, cancel a scheduled change, swap, history.
- **Staff:** create, deactivate / activate, workload warnings.
- **Menu:** dishes by category with prices; hide a dish from new bills. A price change never alters bills already issued.
- **Settings:** reservation length and GST rate. The **Advanced** tab holds the technical screens most restaurant staff never need:
  - Automations: switch on, configure and run the four flows; run log.
  - Webhooks: endpoints, events, signing secret (shown once, rotatable), test event, delivery log with attempts and retry.
  - Email outbox: delivery status, attempt log, manual retry.

**Waiter screens:**

- **Today's service** (home): today's guests on their tables with **Check in**, **No-show**, **New bill**, **show QR** and **Guests left**; counts of expected, seated, open bills and departed guests; their tables right now, with a walk-in bill button.
- **Floor plan, reservations and bills**, limited to their own tables.
- **My tables:** current tables and assignment history.

**Customer screens:**

- **Book a table, My reservations** (change or cancel until check-in), **Notifications**.
- The bill appears on the reservation as soon as it is issued, with **View & pay**, together with "Your bill is ready" and "Payment received" notifications.

## 5. Dine-in service and QR payment

One visit, from booking to payment:

1. **Booking:** the customer books online, or a walk-in party simply sits down.
2. **Arrival:** on _Today's service_, the waiter presses **Check in** and the floor plan shows the table as seated. If nobody comes, **No-show** frees the table once the booking has started.
3. **Bill:** the waiter presses **New bill**, taps dishes from the menu and presses **Issue bill**. The bill opens with a QR code. The customer gets a "Your bill is ready" notification and sees the bill under _My reservations_.
4. **Payment:** the guest scans the QR code, or presses **View & pay** in their account. The pay page shows the items, GST and total and needs no login. The guest presses **Pay**, and the waiter's open bill turns **Paid** within a few seconds. The waiter can instead mark the bill **Paid in cash** or **Paid by card**.
5. **Departure:** the waiter presses **Guests left** and the table is free for the next party.

**How the pay link works:**

- The link is `/pay/<bill id>.<signature>`. The signature is an HMAC of the bill id with a key derived from the server's secret, so a link can't be guessed or edited to point at another bill. Nothing extra is stored.
- The page shows only the bill number, table, items and totals; no names or contact details.
- The endpoint is rate-limited. Paying twice, or from two phones at once, records the payment once, with method `QR`. A voided bill can't be paid.

**The payment is simulated.** No payment provider is connected and no money moves; the pay page says so. A real version would hand the **Pay** button to a provider's checkout (for example UPI or a card gateway) and mark the bill paid from the provider's signed callback.

**Scanning with a real phone.** The QR code contains the address the waiter's browser is using, and a phone can't open `localhost`. To try it with a phone on the same Wi-Fi:

```bash
ipconfig                                   # Windows: note the IPv4 address, e.g. 192.168.1.20
# in .env, allow that address:
APP_ORIGIN=http://localhost:8081,http://192.168.1.20:8081
docker compose up -d                       # restart with the new setting
```

Open `http://192.168.1.20:8080` on the computer, sign in as the waiter, open a bill and scan its QR code with the phone. Port 8080 is published on all network interfaces; Windows Firewall may ask you to allow it.

## 6. Key business rules

**Reservations:**

- **Hours and slots:** the restaurant is open 12:00–23:00 every day. Bookings start on 30-minute slots and last **120 minutes** (admin-configurable for new bookings). The last start time is closing time minus the duration.
- **Booking window:** at least 30 minutes' notice, at most 60 days ahead.
- **Party size:** up to the largest active table. Tables are never combined.
- **Availability:** every free table that fits is listed, smallest first; the first is marked **Best fit**.
- **Overlaps:** time ranges are half-open `[start, end)`, so a 19:00–21:00 booking doesn't block 21:00. **A table can't be double-booked, and a customer can't hold two overlapping bookings.** PostgreSQL exclusion constraints on `CONFIRMED` rows enforce both. Cancelled bookings never block.
- **Changes:** date, time, party size and table change together in one atomic request and keep the booking's original duration. Changes and cancellations are allowed until the guest is checked in or the booking starts.
- **No holds:** a booking is a single transaction. A conflict returns **409** and the UI refreshes the list. A temporary-hold design is described in section 18.

**Tables and waiters:**

- **Never deleted:** tables and staff are deactivated instead, so history and bills stay intact.
- **Deactivation guards:** a table with ongoing or future bookings can't be deactivated, and its capacity can't drop below a booked party size. The API lists the affected reservations.
- **Assignment history:** waiter assignments are time ranges with an exclusion constraint, so a table never has two waiters at once.
- **Scheduled changes:** changes take effect now or at a scheduled time, and a swap is atomic. Past assignments are never rewritten.
- **Stale screens:** concurrent admin edits are caught with a version check (**409 STALE_VERSION**).
- **Bills keep their waiter:** a bill stores the waiter assigned to its table **when it is issued**, so reassigning a table never changes past bills or sales attribution.

**Bills:**

- **Statuses:** `UNPAID → PAID` or `UNPAID → VOIDED` (a void needs a reason). Paid and voided bills can't be changed; a database trigger enforces this.
- **Snapshots:** line items, prices and the GST rate (5 % by default) are stored on each bill.
- **Who bills:** admins bill any table, from the menu or with free-text lines. Waiters bill only tables assigned to them right now, and only with menu dishes. A visit has at most one open bill, and a no-show can't be billed.
- **Who settles:** staff mark a bill paid by cash or card; the guest can pay through the QR link (simulated). Only admins void.

**Dine-in service:**

- **Check-in:** from 3 hours before the booking until it ends. **No-show:** only after the start. **Guests left:** only after check-in.
- **Changes stop at the door:** once a guest is checked in or marked no-show, the booking can't be changed or cancelled (**409 RESERVATION_STARTED**).
- **Floor plan:** a booking under way whose guest hasn't arrived shows as **Reserved** (guest expected). A checked-in party holds the table until "guests left", for at most 6 hours. A no-show or a departed party frees the table at once. Only unpaid bills from the last 6 hours appear on a table; older ones stay on the Bills page.

## 7. Reliability: how each failure case is handled

| Case from the brief                                  | How it is handled                                                                                                                                                                                                                                                                                                                                                                                                                   | Where it is verified                                                                                |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Duplicate requests** (double-click, network retry) | Each booking and change carries an `Idempotency-Key`; the UI generates one per confirmation dialog. The key is scoped to the user and the operation, and the request body is fingerprinted. A repeat returns the **original response** (`Idempotent-Replayed: true`). The same key with a different body → **422**. Keys expire after 24 h.                                                                                         | reservations tests; manual check against Docker: two identical POSTs → `201`, then `201` + replayed |
| **Two customers booking the same table at once**     | The table row is locked `FOR SHARE` while booking, and the exclusion constraint decides the race. The loser gets **409 TABLE_NOT_AVAILABLE**, and the UI shows a message and refreshes availability.                                                                                                                                                                                                                                | 8 parallel requests → exactly one 201                                                               |
| **Database fails while saving**                      | Everything is one transaction: reservation, audit event, in-app notification, email outbox row and idempotency record. A failure rolls all of it back, and the key is released so a retry works. Deadlocks and serialization failures retry up to 3 times, then **503**. If the database is unavailable → **503**. Clients never see raw SQL errors.                                                                                | a test-only PostgreSQL trigger forces a failure; no fault-injection code ships                      |
| **Notification fails**                               | Email is never sent inside the request. The outbox row is committed with the booking, and a background worker delivers it: claim token + lease, `FOR UPDATE SKIP LOCKED`, 5 attempts (immediately, then after 30 s, 1, 2 and 4 min), then `FAILED`. Admins can retry from _Settings › Advanced › Email outbox_. **The booking is never affected.** The in-app notification is part of the booking transaction, so it always exists. | outbox tests; manual Docker check (below)                                                           |
| **Changes and cancellations**                        | Atomic; the original duration is kept; all rules are re-checked; started bookings are locked; cancelling is idempotent; each change creates an audit event and notifications.                                                                                                                                                                                                                                                       | reservations tests, E2E                                                                             |
| **Waiter assignment changes**                        | Time-ranged history with no overlap, scheduled changes, atomic swap, optimistic version checks. Billing reads the assignment under a shared table lock, so a bill can't be issued with a waiter who is being replaced at that instant.                                                                                                                                                                                              | tables and bills tests                                                                              |
| **Two payments for one bill**                        | Paying is a conditional update on an `UNPAID` bill, so concurrent payments (QR, cash or card) record exactly one `PAID`. A voided bill refuses payment.                                                                                                                                                                                                                                                                             | 5 concurrent QR payments → paid once, counted once in the report                                    |

**See a notification failure yourself (Docker):**

```bash
docker compose stop mailpit        # the mail server is "down"
# book a table in the UI → the booking is confirmed immediately
# Admin → Settings → Advanced → Email outbox: the email is PENDING; the attempt log shows "Connection timeout"
docker compose start mailpit
# within ~30 s the next attempt succeeds → SENT; the email appears at http://localhost:8025
```

This was run against the Docker build: attempt 1 failed with `Connection timeout`, and attempt 2, 30 s later, delivered. If Mailpit stays stopped for more than about 8 minutes, the email becomes `FAILED` and gets a **Retry** button.

Delivery is _at least once_: a crash between sending and recording could send an email twice. Each message has a stable `Message-ID` (`<outbox-ID@saffron-table.test>`) so mail clients can de-duplicate.

## 8. Definition of "sales" and reporting rules

- **Net sales:** the sum of **subtotals (before tax) of `PAID` bills**, grouped by the bill's **issue date in restaurant time (IST)**.
- **Tax collected:** the sum of GST on paid bills.
- **Gross collections:** net sales + tax.
- **Status values:** bill counts and gross totals by current status (`PAID`, `UNPAID`, `VOIDED`), shown separately. Unpaid and voided bills never count as sales.
- **Late payments:** reports use the bill's **current** status. A bill issued in November and paid in December counts as November sales from the moment it is paid, so past months can change.
- **Weekly:** Monday–Sunday weeks, clipped to the month and labelled (`Nov 2–8`). Partial weeks are flagged, with day counts and average daily sales.
- **Waiter / table:** sales are credited to the waiter and table stored on each bill.
- **Reservations per day:** by the reservation's current date, split into confirmed and cancelled.
- **Busiest weekdays:** the average number of confirmed bookings per day for each weekday. A month has 4 or 5 of each weekday, so each total is divided by how many there were; otherwise a month with five Mondays would make Monday look busier than it is.
- **Zero-filled:** days without data show as zero.
- **Reconciliation:** the month total equals the sum of days, weeks, waiters and tables. Tests assert this.
- **Any month:** the dashboard opens on the current month; any month can be selected.

## 9. Time, currency and rounding

- **Storage:** every instant is `TIMESTAMPTZ`, and the database session runs in UTC.
- **Restaurant time:** business rules (opening hours, "today", report days and weeks) are evaluated in **Asia/Kolkata** with Luxon. The UI shows restaurant time with an "IST" label whatever the browser's timezone.
- **Money:** amounts are `NUMERIC(12,2)` in the database, decimal strings in the API and `decimal.js` in calculations, never floating point.
- **Tax:** GST is calculated **once per bill on the subtotal**, rounded **half-up** to the paisa. The rate is stored on each bill.
- **Display:** INR with Indian digit grouping (₹1,23,456.78).

## 10. Security

- **Passwords:** hashed with Argon2id. Email addresses are unique regardless of letter case. Login, registration, refresh and setup are rate-limited, and login takes about the same time whether or not the account exists.
- **First admin:** protected by the setup code (section 3).
- **Access token:** a 15-minute JWT kept **only in memory** and sent as a Bearer header, so it can't be used for CSRF.
- **Refresh session:** 7 days, in an `HttpOnly`, `SameSite=Strict` cookie scoped to `/api/auth`, with an **Origin check**. It rotates on every use; reusing an old token revokes every session for that account.
- **Account status:** checked in the database on every request, so a deactivated user loses access immediately, even with a valid token.
- **Roles:** registration always creates a customer, and unknown fields such as `role` are rejected. Roles can't be changed, and the last active admin can't be deactivated.
- **Pay links:** signed per bill (section 5), rate-limited, and showing no personal data.
- **Headers:** helmet with a strict Content Security Policy. CORS is limited to `APP_ORIGIN`. JSON bodies are capped at 100 kB.
- **Secrets:** `.env` is git-ignored and never committed. Hosted deployments must set their own secrets (section 1).
- **Webhooks:**
  - Only admins can add endpoints, and the server then calls those URLs. In a hosted or multi-tenant setting, add an allow-list or block private address ranges to prevent SSRF.
  - Each call has a timeout, and redirects are not followed.
  - Signing secrets are shown once, then only as a preview.
- **AI briefing:** sends only aggregated forecast numbers and dish names. Guest names, emails and phone numbers are never sent.

## 11. Notifications and connecting a real email service

Each confirmation, change and cancellation creates an **in-app notification** (with an unread badge) and an **email**, and so do bills ("Your bill is ready", "Payment received"). Locally, every email goes to Mailpit at http://localhost:8025.

To use a real provider (for example Amazon SES, SendGrid, Postmark or Mailgun over SMTP), set:

```
SMTP_HOST=smtp.your-provider.com
SMTP_PORT=587                 # STARTTLS (or 465 with SMTP_SECURE=true)
SMTP_USER=...
SMTP_PASS=...
SMTP_FROM="Saffron Table <reservations@your-verified-domain>"
```

No code changes are needed; the outbox and retries work the same. In production you would also verify the sending domain (SPF/DKIM) and could record bounces through a provider webhook.

## 12. Webhooks, automations and the load forecast

**Webhooks** (Settings › Advanced › Webhooks)

- **Events:**
  - `reservation.confirmed`, `reservation.changed`, `reservation.cancelled`
  - `bill.created`, `bill.paid`, `bill.voided`, `bill.unpaid_overdue`
  - `forecast.high_load`
  - `webhook.test` (the **Send test** button)
- **Outbox:** a delivery row is inserted **in the same transaction** as the business change, so an event exists only if the change was saved.
- **Delivery:** a background worker claims rows with `FOR UPDATE SKIP LOCKED`, a claim token and a lease, and sends a JSON POST.
- **Retries:** 5 attempts (immediately, then after 30 s, 1, 2 and 4 min), then `FAILED`. Admins can retry, and every attempt is logged.
- **Headers:**
  - `X-Saffron-Event`
  - `X-Saffron-Event-Id`: stable across retries, so receivers can de-duplicate.
  - `X-Saffron-Delivery`
  - `X-Saffron-Timestamp`
  - `X-Saffron-Signature: sha256=HMAC_SHA256(secret, "<timestamp>.<raw body>")`
- **Payloads:** reservation payloads carry the customer's id and name only, never email or phone.
- **Try it locally:** add an endpoint with the URL `http://webhooks:8080/5af7f0a8-7ab1-4d2e-9c3a-5e1f00d1ab1e`, press **Send test**, and watch it arrive in the inspector (section 1).

**Automation flows** (Settings › Advanced › Automations; each can be switched off, configured or run by hand):

| Flow               | What it does                                                                                           | Default           |
| ------------------ | ------------------------------------------------------------------------------------------------------ | ----------------- |
| Guest reminder     | In-app notification + email to each guest once before their booking                                    | 24 h before       |
| Daily admin digest | Yesterday's sales, open bills, today's bookings and the busiest service ahead, to every admin          | after 10:00 IST   |
| High-load alert    | Notifies admins and sends a `forecast.high_load` webhook for each service forecast above the threshold | 80 %, next 7 days |
| Unpaid bill alert  | Flags bills still unpaid after N hours and sends a `bill.unpaid_overdue` webhook per bill              | 3 h               |

How runs work:

- **Scheduling:** the scheduler checks every 60 s.
- **Atomic runs:** each run is one transaction, guarded by `pg_try_advisory_xact_lock`.
- **Exactly once:** every action is recorded in `automation_actions` with `ON CONFLICT DO NOTHING`. A guest is never reminded twice and an alert never repeats, even with several app instances or a manual run.
- **Failures:** a failed run rolls back its actions and is logged as `FAILED`.

**Next-week load forecast** (Insights). A local, explainable model that uses only this restaurant's data, so it becomes useful once a few weeks of bookings exist:

1. **Baseline:** the weighted average of the same weekday and service (lunch before 16:00, dinner after) over the last 8 weeks. Recent weeks weigh more.
2. **Trend:** parties in the last 28 days against the 28 before, capped at 0.8–1.25.
3. **Floor:** the forecast never falls below what is already booked.
4. **Walk-ins:** estimated from bills without a reservation.
5. Peak load compares simultaneous booked tables with forecast parties per turn and uses the higher estimate. After ten completed visits, the model estimates turns using median dining time bounded to 30–240 minutes. Otherwise it uses the configured duration.
6. Staffing assumes one waiter per four occupied tables. Coverage uses assignments at the busiest booked time or the service midpoint. Check actual shifts before scheduling.
7. **Outputs:** expected guests and sales, a confidence level, rule-based recommendations and a kitchen prep list from the last 28 days' dish mix.

**Insights and restaurant performance**

Open **Admin → Insights**. The outlook refreshes every minute while open. Choose **Demand** to review booking history, attendance, guests and forecast errors. Choose **Staff** to simulate changes or inspect table use. **Kitchen** includes per-service estimates. **Revenue** shows today and yesterday separately from two consecutive 28-day periods. All dates use restaurant time.

Under Demand, an administrator can enter one signed walk-in adjustment per service for local events, holidays, festivals or weather. These are manual estimates. Saving zero clears one. Staffing simulations are temporary and do not change the shared outlook.

**AI Action Centre** stores the team’s status for each recommendation in the current outlook. A changed forecast window or revised recommendation starts a new item. Accepting an item does not message guests or change bookings.

Confidence uses sample coverage and rolling baseline errors. Demo data, adjusted services and sparse observations receive low confidence. Attendance estimates apply historical cancellation and explicitly recorded no-show rates to booked parties once each sample reaches ten. The planning count still protects all bookings.

The scheduler records the first forecast each restaurant day it runs. Weekly accuracy compares matching seven-day-ahead estimates with recorded parties, excluding missed snapshots. A sleeping service may miss days. The Docker startup command applies pending migrations before starting the API. For native deployments run `npm run db:migrate` first.

- Revenue breaks the change in paid subtotals into bill volume at the previous average and the remaining change in average spend. Weekdays compares each completed day with the same day one week earlier.
- Menu shows quantities, sales share, changes in portions, and dishes paired on at least two paid bills. These are sales figures. Calculating profit would require cost data.
- Staff uses assignments effective at reservation start time. Tables measures seat fill for checked-in parties and duration for completed visits. Neither measures employee performance.
- Guests groups booking accounts by frequency of checked-in or paid visits. Attendance counts explicitly recorded no-shows and arrivals. Missing outcomes are excluded from the miss rate.
- Review flags use fixed thresholds. For example, a 20% sales drop with at least ten prior paid bills or a rise of ten percentage points in cancellations with at least ten bookings per period warrants a closer look.

The seven-day forecast starts tomorrow and uses completed days for history. Same-day sales appear in Revenue before they enter the baseline. A confirmed booking inside the forecast window updates the booked count on **Recalculate**. A blank forecast means there is insufficient evidence. Adding an API key does not create sales or reservations.

**Optional Gemini features**

Use the bottom-left chat button on Insights. The admin-only copilot sends your question, up to four previous exchanges, the forecast, review flags and up to 20 rows per summary to Gemini. Staff names are replaced by row numbers. Keep personal data out of questions and menu or table labels. Gemini has no database credentials or SQL execution access. Check generated answers against the reports. The daily briefing shortcut runs on demand. The scheduled digest still uses local calculations.

The weekly briefing works separately.

- **What it does:** with a Gemini API key set, the Insights page asks Gemini (`gemini-3.1-flash-lite`) to turn the forecast into a short staffing and prep briefing.
- **What is sent:** only the aggregated forecast JSON. Opening Insights reuses the saved briefing for the same forecast and model. Selecting Regenerate sends a new request.
- Without a key, the weekly briefing stays hidden. Forecasts, alerts and recommendations still work.

On Render, add `GEMINI_API_KEY` to the web service environment and redeploy. For Docker Compose, put it in the local `.env` file before starting the app. Keep the key server-side. The default model is `gemini-3.1-flash-lite`. Remove any previous `AI_MODEL` override or set it to a Gemini model ID.

Automated tests use a fake model. To verify the live connection, sign in as an administrator and generate a briefing.

## 13. Architecture

```
apps/api        Express 5 + TypeScript: REST API, email and webhook workers, automation scheduler, forecast, migrations runner
apps/web        React 19 + Vite + Tailwind 4: single-page UI (served by the API in Docker)
packages/shared Zod request schemas and types shared by API and UI
db/migrations   Plain SQL migrations (node-pg-migrate)
docs/           decisions.md (decision log), spec.md (requirement traceability), plan.md, progress.md, screenshots
```

- **Database:** PostgreSQL 17 with raw SQL through `pg` (no ORM), so the integrity rules live in the schema: exclusion constraints, composite foreign keys, CHECK constraints and triggers.
- **Validation:** strict Zod schemas reject unknown fields.
- **Passwords and tokens:** Argon2id passwords; JWT access tokens; rotating refresh sessions stored as HMAC hashes.
- **Logging:** structured pino logs with request IDs.
- **Runtime:** one Node process serves the API and the UI, and runs the email worker, the webhook worker and the automation scheduler. All three are safe to run in several instances at once: they rely on `SKIP LOCKED` claims, advisory locks and an exactly-once ledger.

**Main tables:**

- `users`, `refresh_sessions`, `restaurant_settings`
- `dining_tables`, `waiter_assignments` (time ranges)
- `reservations` (time ranges, plus arrival times `seated_at`, `left_at`, `no_show_at`), `reservation_events` (audit), `idempotency_keys`
- `menu_items`, `bills` (with the payment method: cash, card or QR), `bill_items` (price snapshot and the menu dish it came from)
- `notifications` (in-app), `email_outbox`, `email_delivery_attempts`
- `webhook_endpoints`, `webhook_deliveries` (outbox), `webhook_delivery_attempts`
- `automation_flows`, `automation_runs`, `automation_actions` (exactly-once ledger), `ai_briefings` (cache)
- `seed_runs`

## 14. Local development without Docker

Requirements: Node.js 24, npm 11, and Docker (for PostgreSQL and Mailpit only).

```bash
npm install
cp .env.example .env                  # then put two long random secrets in it
npm run infra:up                      # db (55432), mailpit (8025/1025), isolated test db (55433)
npm run db:migrate
npm run dev:api                       # http://localhost:8080 (API); prints the setup code while no admin exists
npm run dev:web                       # http://localhost:5173 (UI, forwards /api to 8080)
```

Other scripts:

- `npm run db:reset -- --yes --empty`: deletes everything and recreates the schema, back to first-run setup. It refuses to run without `--yes`.
- `npm run build`, `npm run typecheck`, `npm run lint`, `npm run format:check`

## 15. Environment variables

All variables are checked at startup; an invalid value stops the process with a clear message. `.env.example` documents each one.

| Variable                                                       | Default                                      | Purpose                                                                   |
| -------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------- |
| `DATABASE_URL`                                                 | — (required)                                 | PostgreSQL connection string                                              |
| `JWT_ACCESS_SECRET`                                            | — (required, ≥ 32 chars)                     | Signs 15-minute access tokens; pay-link signatures are derived from it    |
| `REFRESH_TOKEN_PEPPER`                                         | — (required, ≥ 32 chars)                     | HMAC key for stored refresh-token hashes                                  |
| `ALLOW_INSECURE_DEMO_SECRETS`                                  | `false`                                      | Allows the built-in local secrets in production (local Compose only)      |
| `ACCESS_TOKEN_TTL_SECONDS` / `REFRESH_SESSION_TTL_DAYS`        | `900` / `7`                                  | Token lifetimes                                                           |
| `APP_ORIGIN`                                                   | `http://localhost:5173`                      | Comma-separated allowed browser addresses (CORS and sign-in Origin check) |
| `COOKIE_SECURE`                                                | `false`                                      | Set `true` behind HTTPS (also enables HSTS and upgrade-insecure-requests) |
| `AUTH_RATE_LIMIT_MAX`                                          | `30`                                         | Login/register/refresh/setup attempts per 15 min per IP                   |
| `SETUP_CODE`                                                   | unset (random per start, printed in the log) | Code for creating the first admin (section 3); at least 8 characters      |
| `SEED_DEMO`                                                    | Compose and `.env.example`: `false`          | `false` = start empty. `true` loads the brief's sample dataset (below)    |
| `RESTAURANT_TIMEZONE` / `RESTAURANT_CURRENCY`                  | `Asia/Kolkata` / `INR`                       | Restaurant time and currency                                              |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_FROM`                        | `localhost` / `1025` / Saffron Table address | Outgoing mail                                                             |
| `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS`                      | `false` / empty                              | Optional TLS and authentication for a real provider                       |
| `SMTP_TIMEOUT_MS`                                              | `10000`                                      | Must be shorter than `OUTBOX_LEASE_MS`                                    |
| `OUTBOX_WORKER_ENABLED` / `OUTBOX_POLL_MS` / `OUTBOX_LEASE_MS` | `true` / `2000` / `60000`                    | Background email worker                                                   |
| `WEBHOOK_WORKER_ENABLED` / `WEBHOOK_TIMEOUT_MS`                | `true` / `5000`                              | Webhook delivery worker; timeout must be shorter than `OUTBOX_LEASE_MS`   |
| `DEMO_WEBHOOK_URL`                                             | unset (Compose: the inspector container)     | Used only with the sample dataset: registers an endpoint for every event  |
| `AUTOMATION_ENABLED` / `AUTOMATION_TICK_MS`                    | `true` / `60000`                             | Automation scheduler and how often it checks                              |
| `GEMINI_API_KEY` / `AI_MODEL`                               | empty / `gemini-3.1-flash-lite`                    | Optional AI briefing on the Insights page; empty turns it off             |
| `PORT`, `LOG_LEVEL`, `NODE_ENV`                                | `8080`, `info`, `development`                | Runtime                                                                   |
| `WEB_DIST_DIR`                                                 | unset (image: `/app/apps/web/dist`)          | If set, the API also serves the built UI                                  |
| `MIGRATIONS_DIR`                                               | `<repo>/db/migrations`                       | Migration files location                                                  |
| `TEST_DATABASE_URL`                                            | `…127.0.0.1:55433/restaurant_test`           | Test suite only; the database name must end in `_test`                    |

**The brief's sample dataset.** The brief asks for seed data: 20 tables, 5 waiters with assignment history, and November 2026 reservations and bills for the dashboard. It is included but **off by default**. To load it on an empty database: `docker compose down -v`, then `SEED_DEMO=true docker compose up --build` (PowerShell: `$env:SEED_DEMO="true"; docker compose up --build`). It creates fictional accounts with public passwords and shows one-click sign-in buttons on the login page, so use it only on your own machine.

## 16. Tests

```bash
npm run infra:up      # the API tests use an isolated test database on port 55433
npm test              # API: Vitest + Supertest against real PostgreSQL
```

**Results:**

- **API:** 14 test files, **157 tests passed**.
- **End-to-end, fresh install:** `onboarding.spec.ts` passed against the Docker build with an empty database. It runs a whole restaurant setup and one dine-in visit, including the QR payment on a phone-sized screen.
- **End-to-end, full restaurant:** 7 Playwright tests passed against the Docker build loaded with the sample dataset (`app.spec.ts`: the main flows for each role; `actions.spec.ts`: every admin write action through the UI, read back from the API, including a live webhook delivery to the inspector).
- `npm run typecheck`, `npm run lint` and `npm run format:check` are clean.

| Suite                                                      | Covers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test/db/schema.test.ts`                                   | Exclusion constraints (table and customer overlap, back-to-back allowed, cancelled ignored), role foreign keys, bill immutability triggers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `test/auth/setup.test.ts`                                  | First-admin setup: needs the server code (case- and dash-insensitive), creates an admin and signs in; wrong code → 403 and nothing created; closed once an admin exists (409); **6 concurrent attempts → exactly one admin**; rejects a role field and a weak password; an empty restaurant serves every admin screen and runs every automation without errors                                                                                                                                                                                                                                                                                                       |
| `test/auth/auth.test.ts`                                   | Registration can't set a role, case-insensitive email, refresh rotation and reuse detection, Origin check, deactivated user with a live token, 401/403/404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `test/tables/tables-assignments.test.ts`                   | Boundary timestamps, scheduled changes, cancel and swap (atomic), stale versions, concurrent reassignment, deactivation guards, last-admin guard                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `test/reservations/reservations.test.ts`                   | Booking window, capacity, **8 concurrent customers for one table → exactly one 201**, double-click with the same key → one reservation, key reuse → 422, **failed save rolls back everything** (test-only trigger), deadlock retry and give-up (503), atomic modify, cancel frees the slot, started reservations locked, cross-customer and cross-waiter access                                                                                                                                                                                                                                                                                                      |
| `test/notifications/outbox.test.ts`                        | Delivery failure keeps the reservation, backoff 30 s / 1 / 2 / 4 min, `FAILED` after 5 attempts, manual retry keeps history, lease recovery, a stale worker can't overwrite, `SKIP LOCKED`                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `test/bills/bills.test.ts`, `test/reports/reports.test.ts` | Half-up tax rounding, precision limits, pay/void transitions including concurrent pay vs void, waiter attribution across a table swap, report reconciliation (month = Σ days = Σ weeks = Σ waiters = Σ tables), November 2026 week buckets, weekday averages                                                                                                                                                                                                                                                                                                                                                                                                         |
| `test/dinein/dinein.test.ts`                               | Menu managed by admins, waiters see dishes on sale only, duplicate names refused; check-in window, double check-in refused, audit events; no-show only after the start; "guests left" only after check-in; change/cancel blocked once seated; waiters bill only their current tables and only from the menu, price snapshot kept after a price change; one open bill per visit; no bill for a no-show; customers see only bills for their own visits and get notifications; waiter marks paid by card but can't void; forged or altered pay links refused; **5 concurrent QR payments → paid exactly once**, counted once in the report; a voided bill can't be paid |
| `test/floor/floor.test.ts`                                 | Status rules; `BILLED` while a bill is unpaid, and yesterday's unpaid bill no longer sits on the table; a booking under way but not checked in shows `RESERVED`; waiters limited to current tables, customers refused; day availability slots with free-table counts, too-soon and fully-booked slots                                                                                                                                                                                                                                                                                                                                                                |
| `test/webhooks/webhooks.test.ts`                           | Secret returned once then previewed; admin-only and validated; events only for active, subscribed endpoints; nothing sent when the booking rolls back; signed request verifies and is marked `SENT`; non-2xx retried with backoff → `FAILED` after 5 → manual retry; network errors count as failed attempts; test event                                                                                                                                                                                                                                                                                                                                             |
| `test/automation/automation.test.ts`                       | Guest reminder sent exactly once; racing runners never double-send; a run that breaks midway is logged `FAILED` and sends nothing; digest waits for its time and sends once a day; each overdue bill flagged once with a webhook; config validation; disabled flow refused                                                                                                                                                                                                                                                                                                                                                                                           |
| `test/insights/forecast.test.ts`                           | Turns and load levels; deterministic weekday baseline; never below what is booked; high-load alert fires once per service with a webhook; admin-only; AI off without a credential while the forecast works; briefing sends only aggregated numbers and is cached (fake model)                                                                                                                                                                                                                                                                                                                                                                                        |
| `test/seed/seed.test.ts`                                   | The sample dataset loads idempotently and reconciles                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `apps/web/e2e/onboarding.spec.ts`                          | Fresh install: `/login` → `/setup` → wrong code refused → admin created → checklist → add a waiter, two tables and two dishes → checklist gone → a customer registers and books today → the waiter checks the guest in → bills from the menu → QR code → the guest pays on a phone-sized screen → the waiter's screen turns paid by itself → guests left → the customer sees the paid bill and a "Payment received" notification → the dashboard shows the sale                                                                                                                                                                                                      |
| `apps/web/e2e/app.spec.ts`                                 | Customer registers → books → changes → cancels → sees notifications; admin dashboard, floor plan, insights, automations, webhook test delivery, management screens; a waiter sees only their own tables                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `apps/web/e2e/actions.spec.ts`                             | Every admin write action through the UI with its effect read back from the API: issue a bill from the menu, QR code, paid in cash, void; schedule and cancel a reassignment; add and deactivate staff; save settings; run an automation; create, disable and rotate a webhook; floor plan details; notifications; admin cancels a booking                                                                                                                                                                                                                                                                                                                            |

Tests run the server with `TZ=America/New_York`, and the browser tests use the same zone, which shows that nothing depends on the machine's timezone.

**Running the browser tests** (`npx playwright install chromium` once):

- **Fresh-install spec:** needs an empty database and a known setup code. The guest books **today** and is checked in, which opens 3 hours before the booking, so the spec runs only while today still has a bookable slot (about 09:00–20:25 restaurant time) and skips otherwise.

  ```bash
  docker compose down -v
  SETUP_CODE=E2E-ONBOARD-2026 docker compose up --build -d
  E2E_SETUP_CODE=E2E-ONBOARD-2026 E2E_BASE_URL=http://localhost:8080 npm run -w @rr/web test:e2e
  ```

- **Full-restaurant specs:** need the sample dataset, and they sign in more than the default 30 times per 15 minutes, so raise the limit for the run:

  ```bash
  docker compose down -v
  SEED_DEMO=true AUTH_RATE_LIMIT_MAX=500 docker compose up --build -d
  E2E_BASE_URL=http://localhost:8080 npm run -w @rr/web test:e2e
  ```

Both commands start with `down -v`, which **deletes your data**; run them on a copy you don't need. Afterwards, return to an empty restaurant with `docker compose down -v && docker compose up --build -d`. The runs also regenerate the screenshots in `docs/screenshots/`.

## 17. Screenshots

Taken by the browser tests. Screens 20, 21 and 23–27 come from a fresh install; the others show a full restaurant (the brief's sample dataset), so the dashboard has a month of data.

| Screen                                                         | Screenshot                                            |
| -------------------------------------------------------------- | ----------------------------------------------------- |
| First-run setup: create the first admin                        | ![](docs/screenshots/20-first-run-setup.png)          |
| Dashboard with the getting-started checklist                   | ![](docs/screenshots/21-getting-started.png)          |
| Login                                                          | ![](docs/screenshots/01-login.png)                    |
| Customer: booking (date, guests, time slots by service, table) | ![](docs/screenshots/02-customer-booking.png)         |
| Customer: confirm booking                                      | ![](docs/screenshots/03-customer-confirm.png)         |
| Customer: my reservations                                      | ![](docs/screenshots/04-customer-my-reservations.png) |
| Customer: notifications                                        | ![](docs/screenshots/05-customer-notifications.png)   |
| Admin: dashboard                                               | ![](docs/screenshots/06-admin-dashboard.png)          |
| Admin: floor plan                                              | ![](docs/screenshots/07-admin-floor-plan.png)         |
| Admin: insights (next week's load)                             | ![](docs/screenshots/08-admin-insights.png)           |
| Admin: Settings › Advanced › Automations                       | ![](docs/screenshots/09-admin-automations.png)        |
| Admin: Settings › Advanced › Webhooks and delivery log         | ![](docs/screenshots/10-admin-webhooks.png)           |
| Admin: tables & waiters                                        | ![](docs/screenshots/11-admin-tables.png)             |
| Admin: assignment history                                      | ![](docs/screenshots/12-admin-assignment-history.png) |
| Admin: staff                                                   | ![](docs/screenshots/13-admin-staff.png)              |
| Admin: bill with table and waiter                              | ![](docs/screenshots/14-admin-bill-detail.png)        |
| Admin: reservations                                            | ![](docs/screenshots/15-admin-reservations.png)       |
| Admin: Settings › Advanced › Email outbox                      | ![](docs/screenshots/16-admin-outbox.png)             |
| Admin: menu                                                    | ![](docs/screenshots/22-admin-menu.png)               |
| Waiter: today's service                                        | ![](docs/screenshots/17-waiter-service.png)           |
| Waiter: floor plan (own tables only)                           | ![](docs/screenshots/18-waiter-floor-plan.png)        |
| Waiter: own bills only                                         | ![](docs/screenshots/19-waiter-bills.png)             |
| Waiter: today's service after a visit                          | ![](docs/screenshots/23-waiter-service.png)           |
| Waiter: bill with QR code                                      | ![](docs/screenshots/24-bill-qr.png)                  |
| Guest's phone: pay page (simulated payment)                    | ![](docs/screenshots/25-pay-page.png)                 |
| Guest's phone: payment successful                              | ![](docs/screenshots/26-pay-success.png)              |
| Customer: paid bill on the reservation                         | ![](docs/screenshots/27-customer-bill.png)            |

A walkthrough script for the demo video is in [`docs/demo-script.md`](docs/demo-script.md).

## 18. Limitations, deviations and future work

**Not built in this version (by decision; see `docs/decisions.md`):**

- **Bookings:** phone bookings and admin-created bookings for customers; combining tables for large parties.
- **Calendar:** holidays and special opening hours; per-day schedules.
- **Money:** refunds, split bills, discounts and tips; editing bills (void and re-issue instead); a real payment provider (the QR payment is simulated).
- **Accounts:** role changes; password reset by email.
- **Dark mode.**
- **Webhook endpoint URLs** are not restricted to public addresses (see Security).
- **Waiter handover:** a reservation is visible to the waiter assigned when it **starts**. If the table changes waiter mid-meal, the next waiter doesn't see it in their list.

**Temporary holds (designed, not built).** This version books in one atomic step and returns 409 on conflict. A hold-based flow would insert a `HELD` reservation with `hold_expires_at = now() + 5 min`, extend the exclusion constraint to unexpired holds, turn `HELD` into `CONFIRMED` with a conditional update, and release expired holds with a sweeper. It adds a third status and a background job, which isn't worth it at this booking volume.

**Deviations from the brief and the original plan:**

- **Starts empty:** the brief's sample dataset is still included (section 15), but a plain `docker compose up` starts an empty restaurant with first-run setup. This keeps public passwords off a real installation.
- **Dine-in service (added after the first version, on request):** the brief had billing as an admin task and gave customers no access to bills. This version adds check-in, a menu, waiter billing of their own tables, customer access to bills for their own visits, and a simulated QR payment. Decision D16 in `docs/decisions.md` records each changed rule.
- **Seed location:** the sample-data code is in `apps/api/src/seed/` (it needs Argon2 and the database pool) rather than `db/seed/`.
- **UI components:** they follow shadcn/ui conventions but were written by hand in `apps/web/src/components/ui.tsx` instead of generated with the shadcn CLI, which avoids extra runtime dependencies.
- **Hosting and GitHub:** no hosted deployment or public repository yet; this is pending a separate decision.

**Future enhancements:**

- Hosted deployment with managed PostgreSQL and a real SMTP provider.
- A real payment provider behind the QR pay page.
- Customer profile editing and password reset.
- Waitlist and holds.
- Drag-and-drop floor plan editor (tables are currently laid out per area).
- CSV exports for reports.
- A separate worker process for email at higher volume.
