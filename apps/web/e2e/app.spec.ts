import { expect, test, type Page } from '@playwright/test';

// These tests use the demo data (SEED_DEMO=true); the onboarding spec covers an empty installation.
test.skip(!!process.env.E2E_SETUP_CODE, 'Needs demo data');

const SHOTS = '../../docs/screenshots';
async function shot(page: Page, name: string, fullPage = false) {
  // Full-page captures must start at the top, or the sticky header and fixed sidebar land mid-image.
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}

/** A date N days from today in the restaurant timezone (YYYY-MM-DD). */
const istDate = (plusDays: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + plusDays * 86_400_000));

async function login(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

const nav = (page: Page, name: string | RegExp) => page.getByRole('navigation').getByRole('link', { name }).first();

test('customer registers, books, changes and cancels a reservation', async ({ page }) => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await shot(page, '01-login');

  const email = `e2e.${Date.now()}@example.test`;
  await page.getByRole('link', { name: 'Create an account' }).click();
  await page.getByLabel('Full name').fill('Test Guest');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('Guest@12345');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Book a table' })).toBeVisible();

  // Step 1: date, party size, time slot, table. (+9 days is past the seeded busy week.)
  await page.getByLabel('Pick another date').fill(istDate(9));
  const guests = page.getByRole('group', { name: 'Number of guests' });
  await guests.getByRole('button', { name: 'More' }).click();
  await guests.getByRole('button', { name: 'More' }).click();
  await expect(guests).toContainText('4');
  await page.getByRole('button', { name: /^19:00/ }).click();
  await expect(page.getByRole('button', { name: /Best fit/ })).toBeVisible();
  await page.getByRole('button', { name: /Best fit/ }).click();
  await shot(page, '02-customer-booking', true);

  // Step 2: confirm.
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Confirm your details' })).toBeVisible();
  await shot(page, '03-customer-confirm');
  await page.getByRole('button', { name: 'Confirm reservation' }).click();
  await expect(page.getByRole('heading', { name: 'Your table is booked' })).toBeVisible();
  await expect(page.getByText('19:00–21:00')).toBeVisible();

  await nav(page, 'My reservations').click();
  await expect(page.getByText('19:00–21:00')).toBeVisible();
  await shot(page, '04-customer-my-reservations');

  // Change: move to 20:00 (original duration kept).
  await page.getByRole('button', { name: 'Change' }).click();
  await page.getByRole('dialog').getByLabel('Time').selectOption('20:00');
  await expect(page.getByRole('dialog').getByText('Current', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('20:00–22:00')).toBeVisible();

  // Cancel.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel reservation' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: 'Cancelled' }).click();
  await expect(page.getByText('20:00–22:00')).toBeVisible();

  await nav(page, 'Notifications').click();
  await expect(page.getByText(/confirmed/i).first()).toBeVisible();
  await expect(page.getByText(/updated/i).first()).toBeVisible();
  await expect(page.getByText(/cancelled/i).first()).toBeVisible();
  await shot(page, '05-customer-notifications');
});

test('admin dashboard, insights, automations, webhooks and management screens', async ({ page }) => {
  await login(page, 'admin@saffron-table.test', 'Admin@12345');
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('Net sales by day')).toBeVisible();
  await expect(page.getByText('Top-selling dishes')).toBeVisible();
  await expect(page.getByText('Nov 2–8')).toBeVisible();
  await page.waitForTimeout(800); // let charts finish their first layout
  await shot(page, '06-admin-dashboard', true);

  await nav(page, 'Floor plan').click();
  await expect(page.getByRole('heading', { name: 'Floor plan' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Table T01/ })).toBeVisible();
  await shot(page, '07-admin-floor-plan', true);

  await nav(page, /Insights/).click();
  await expect(page.getByRole('heading', { name: "Next week's load" })).toBeVisible();
  await expect(page.getByText('Service grid').first()).toBeVisible();
  await expect(page.getByText('Recommendations').first()).toBeVisible();
  await page.waitForTimeout(800);
  await shot(page, '08-admin-insights', true);

  // The technical tools live under Settings › Advanced.
  await nav(page, 'Settings').click();
  await nav(page, 'Automations').click();
  await expect(page.getByRole('heading', { name: 'Automations' })).toBeVisible();
  await expect(page.getByText('High-load alert').first()).toBeVisible();
  await shot(page, '09-admin-automations', true);

  // Webhooks: send a test event to the seeded demo endpoint and watch it get delivered.
  await nav(page, 'Webhooks').click();
  await expect(page.getByRole('heading', { name: 'Webhooks' })).toBeVisible();
  const endpoints = await page.getByRole('button', { name: 'Send test' }).count();
  if (endpoints > 0) {
    await page.getByRole('button', { name: 'Send test' }).first().click();
    await expect(page.getByText('Test event queued')).toBeVisible();
    // The worker polls every few seconds; the log refreshes every 5 s.
    await expect(page.getByRole('row', { name: /webhook\.test.*Sent/ }).first()).toBeVisible({ timeout: 30_000 });
  }
  await shot(page, '10-admin-webhooks', true);

  await nav(page, 'Tables & waiters').click();
  await expect(page.getByRole('cell', { name: 'T01' })).toBeVisible();
  await shot(page, '11-admin-tables', true);
  await page.getByRole('row', { name: /T04/ }).getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('dialog')).toContainText('Open-ended');
  await shot(page, '12-admin-assignment-history');
  await page.keyboard.press('Escape');

  await nav(page, 'Staff').click();
  await expect(page.getByRole('heading', { name: 'Staff' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'waiter1@saffron-table.test' })).toBeVisible();
  await shot(page, '13-admin-staff');

  await nav(page, /^Menu$/).click();
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible();
  await expect(page.getByText('Paneer Tikka')).toBeVisible();
  await shot(page, '22-admin-menu', true);

  await nav(page, 'Bills').click();
  await expect(page.getByRole('button', { name: 'View' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'View' }).first().click();
  await expect(page.getByRole('dialog')).toContainText('Waiter');
  await shot(page, '14-admin-bill-detail');
  await page.keyboard.press('Escape');

  await nav(page, 'Reservations').click();
  await page.getByRole('button', { name: 'November 2026' }).click();
  await expect(page.getByText(/\d+ reservations/)).toBeVisible();
  await shot(page, '15-admin-reservations');

  await nav(page, 'Settings').click();
  await nav(page, 'Email outbox').click();
  await expect(page.getByRole('heading', { name: 'Email outbox' })).toBeVisible();
  await shot(page, '16-admin-outbox');
});

test('waiter sees own tables, floor and bills only', async ({ page }) => {
  await login(page, 'waiter1@saffron-table.test', 'Waiter@12345');
  // A waiter starts on today's service: their guests, check-in and bills.
  await expect(page.getByRole('heading', { name: 'Service' })).toBeVisible();
  await expect(page.getByText("Today's guests")).toBeVisible();
  await shot(page, '17-waiter-service', true);

  await nav(page, 'Floor plan').click();
  await expect(page.getByRole('heading', { name: 'Floor plan' })).toBeVisible();
  // Only the waiter's own tables (4) are on their floor plan.
  await expect(page.getByRole('button', { name: /^Table T\d+,/ })).toHaveCount(4);
  await shot(page, '18-waiter-floor-plan');

  await nav(page, 'Bills').click();
  await expect(page.getByRole('button', { name: 'View' }).first()).toBeVisible();
  // Every bill in the list is credited to this waiter.
  const waiterCells = await page.locator('tbody tr td:nth-child(4)').allTextContents();
  expect(waiterCells.length).toBeGreaterThan(0);
  expect(new Set(waiterCells)).toEqual(new Set(['Aarav Mehta']));
  await shot(page, '19-waiter-bills');
  // Admin-only pages are not reachable.
  await page.goto('/admin/insights');
  await expect(page.getByRole('heading', { name: 'Service' })).toBeVisible();
});
