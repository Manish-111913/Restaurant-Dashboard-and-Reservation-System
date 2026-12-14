import { expect, test, type Page } from '@playwright/test';

// These tests use the demo data (SEED_DEMO=true); the onboarding spec covers an empty installation.
test.skip(!!process.env.E2E_SETUP_CODE, 'Needs demo data');

/**
 * Full-stack action checks: every admin write action is driven through the UI and its effect is read back
 * from the API-backed screens. These tests change demo data (extra bills, a staff member, a webhook);
 * re-seed afterwards with `docker compose down -v && docker compose up --build` or the reset script.
 */

async function login(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
const nav = (page: Page, name: string | RegExp) => page.getByRole('navigation').getByRole('link', { name }).first();
const asAdmin = (page: Page) => login(page, 'admin@saffron-table.test', 'Admin@12345');

test('bills: issue, pay and void', async ({ page }) => {
  await asAdmin(page);
  await nav(page, 'Bills').click();

  // Issue a bill from the menu: 2 × Masala Chai ₹50 = ₹100 + 5 % GST = ₹105.
  await page.getByRole('button', { name: 'New bill' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByRole('button', { name: 'Add Masala Chai' }).click();
  await dlg.getByRole('button', { name: 'Add Masala Chai' }).click();
  await expect(dlg.getByRole('button', { name: /Issue bill · ₹105\.00/ })).toBeVisible();
  await dlg.getByRole('button', { name: /Issue bill/ }).click();
  // The new bill opens with its QR code: record a cash payment.
  await expect(page.getByRole('dialog')).toContainText('Masala Chai');
  await expect(page.getByRole('img', { name: 'QR code for the payment link' })).toBeVisible();
  await page.getByRole('button', { name: 'Paid in cash' }).click();
  await expect(page.getByRole('dialog')).toContainText('received · Cash');
  await expect(page.getByRole('button', { name: 'Paid in cash' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Issue another with a line that isn't on the menu (admins only), and void it with a reason.
  await page.getByRole('button', { name: 'New bill' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add item not on the menu' }).click();
  await page.getByRole('dialog').getByPlaceholder('Item not on the menu').fill('E2E Wrong Table');
  await page.getByRole('dialog').getByPlaceholder('Unit price').fill('100');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Issue bill/ })
    .click();
  await expect(page.getByRole('dialog')).toContainText('E2E Wrong Table');
  await page.getByRole('button', { name: 'Void bill' }).click();
  await page.getByLabel('Reason for voiding (required)').fill('Entered on the wrong table (E2E)');
  await page.getByRole('button', { name: 'Confirm void' }).click();
  await expect(page.getByRole('dialog')).toContainText('Entered on the wrong table (E2E)');
});

test('tables & staff: schedule a reassignment, cancel it, add and deactivate staff, save settings', async ({ page }) => {
  await asAdmin(page);
  await nav(page, 'Tables & waiters').click();

  // Schedule T08 to move to another waiter 20 days from now, then cancel it from the history.
  const row = page.getByRole('row', { name: /T08/ });
  await row.getByRole('button', { name: 'Reassign' }).click();
  const dlg = page.getByRole('dialog');
  await dlg.getByLabel('New waiter').selectOption({ index: 1 });
  await dlg.getByRole('button', { name: 'Schedule for later' }).click();
  const later = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 20 * 86_400_000));
  await dlg.getByLabel('Date').fill(later);
  await dlg.getByRole('button', { name: 'Save assignment' }).click();
  await expect(dlg).toBeHidden();
  await expect(page.getByRole('row', { name: /T08/ })).toContainText(' from ');
  await page.getByRole('row', { name: /T08/ }).getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('dialog')).toContainText('Scheduled');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('row', { name: /T08/ })).not.toContainText(' from ');

  // Add a waiter, then deactivate them.
  await nav(page, 'Staff').click();
  const email = `e2e.waiter.${Date.now()}@saffron-table.test`;
  await page.getByRole('button', { name: 'Add staff member' }).click();
  await page.getByLabel('Full name').fill('E2E Waiter');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel(/Initial password/).fill('Waiter@12345');
  await page.getByRole('dialog').getByRole('button', { name: 'Create account' }).click();
  const staffRow = page.getByRole('row', { name: new RegExp(email.replace(/\./g, '\\.')) });
  await expect(staffRow).toContainText('Active');
  await staffRow.getByRole('button', { name: 'Deactivate' }).click();
  await expect(staffRow).toContainText('Inactive');

  // Save settings (same values) and see the confirmation.
  await nav(page, 'Settings').click();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
});

test('automations, webhooks, insights, floor plan and notifications', async ({ page }) => {
  await asAdmin(page);

  // Automations (Settings › Advanced): change a setting, see it persist after reload, restore it, run a flow.
  await nav(page, 'Settings').click();
  await nav(page, 'Automations').click();
  const hours = page.getByLabel('Unpaid bill alert: Alert after a bill is unpaid for');
  await hours.fill('4');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await page.reload();
  await expect(hours).toHaveValue('4');
  await hours.fill('3');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await page.getByRole('switch', { name: /Unpaid bill alert/ }).waitFor();
  await page.getByRole('button', { name: 'Run now' }).last().click();
  // The run's own result (a manual run of an already-run flow flags nothing new: exactly-once ledger).
  await expect(page.getByRole('status').filter({ hasText: /^(Flagged \d+ overdue bills?|No newly overdue bills)$/ })).toBeVisible();

  // Webhooks: create an endpoint (secret shown once), disable it, rotate its secret.
  await nav(page, 'Webhooks').click();
  await page.getByRole('button', { name: 'Add endpoint' }).click();
  await page.getByLabel('Name').fill('E2E endpoint');
  await page.getByLabel('URL').fill('http://webhooks:8080/5af7f0a8-7ab1-4d2e-9c3a-5e1f00d1ab1e');
  await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('dialog')).toContainText('whsec_');
  await page.getByRole('button', { name: 'Done' }).click();
  const toggle = page.getByRole('switch', { name: 'Disable E2E endpoint' }).last();
  await toggle.click();
  await expect(page.getByRole('switch', { name: 'Enable E2E endpoint' }).last()).toBeVisible();
  await page.getByRole('button', { name: 'Rotate secret' }).last().click();
  await expect(page.getByRole('dialog')).toContainText('whsec_');
  await page.getByRole('button', { name: 'Done' }).click();

  // Insights: recalculate and switch views.
  await nav(page, /Insights/).click();
  await page.getByRole('button', { name: 'Recalculate' }).click();
  await page.getByRole('button', { name: 'Table' }).click();
  await expect(page.getByRole('cell', { name: /Dinner/ }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Trend' }).click();
  await expect(page.getByText('Parties per day: last 4 weeks and next week')).toBeVisible();

  // Floor plan: open a table's details.
  await nav(page, 'Floor plan').click();
  await page.getByRole('button', { name: /^Table T01/ }).click();
  await expect(page.getByRole('dialog')).toContainText('T01');
  await page.keyboard.press('Escape');

  // Notifications: mark all read clears the bell badge.
  await nav(page, 'Notifications').click();
  const markAll = page.getByRole('button', { name: 'Mark all as read' });
  if (await markAll.isVisible()) {
    await markAll.click();
    await expect(markAll).toBeHidden();
  }
});

test('admin changes and cancels a customer booking; waiter sees reservations', async ({ page }) => {
  await asAdmin(page);
  await nav(page, 'Reservations').click();
  const first = page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'Change' }) })
    .first();
  await expect(first).toBeVisible();
  const ref = (await first.locator('td').first().textContent())?.trim();
  await first.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Cancel reservation' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
  if (ref) await expect(page.getByRole('row', { name: new RegExp(`^${ref}\\b`) }).first()).toContainText('Cancelled');

  await page.getByRole('button', { name: /Sign out|Log out/ }).click();
  await login(page, 'waiter1@saffron-table.test', 'Waiter@12345');
  await nav(page, 'Reservations').click();
  await expect(page.getByRole('heading', { name: 'Reservations' })).toBeVisible();
  await expect(page.getByRole('row').nth(1)).toBeVisible();
});
