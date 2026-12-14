import { expect, test, type Page } from '@playwright/test';

/**
 * Fresh installation, end to end, as one evening of dine-in service:
 * first admin via /setup → waiter → tables → menu → customer books today → waiter checks the
 * guest in → bills them from the menu → guest pays by scanning the QR code → guests leave →
 * the customer sees the paid bill → the sale is on the dashboard.
 *
 * Needs an EMPTY database and the server's setup code:
 *   SEED_DEMO=false SETUP_CODE=… docker compose up   then   E2E_SETUP_CODE=… npx playwright test onboarding
 * Check-in opens 3 hours before a booking and bookings need 30 minutes' notice, so the test
 * only runs while today still has a bookable slot (roughly 09:00–20:25 restaurant time).
 */
const SETUP_CODE = process.env.E2E_SETUP_CODE;
test.skip(!SETUP_CODE, 'Runs only against an empty database (set E2E_SETUP_CODE)');

const istMinutes = () => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
    .format(new Date())
    .split(':')
    .map(Number);
  return h * 60 + m;
};
test.skip(istMinutes() < 9 * 60 || istMinutes() > 20 * 60 + 25, 'Needs a bookable slot today within the 3-hour check-in window');

const SHOTS = '../../docs/screenshots';
const nav = (page: Page, name: string | RegExp) => page.getByRole('navigation').getByRole('link', { name }).first();

const OWNER = { name: 'Meera Kapoor', email: 'owner@my-restaurant.test', password: 'Owner@12345' };
const WAITER = { name: 'Rahul Singh', email: 'rahul@my-restaurant.test', password: 'Waiter@12345' };
const GUEST = { name: 'Anita Desai', email: `anita.${Date.now()}@example.test`, password: 'Guest@12345' };
const DISHES = [
  { name: 'Paneer Tikka', category: 'Starters', price: '300' },
  { name: 'Mango Lassi', category: 'Drinks', price: '110' },
];
// 300 + 110 = 410.00 before GST; 5% GST = 20.50; total 430.50.

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test('fresh restaurant: setup → staff → tables → menu → booking → check-in → bill → QR payment', async ({ page, browser }) => {
  test.setTimeout(120_000);

  // 1. A new installation sends visitors to first-run setup; there are no demo accounts.
  await page.goto('/login');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole('heading', { name: 'Set up your restaurant' })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/20-first-run-setup.png` });

  // A wrong code is refused.
  await page.getByLabel('Setup code').fill('WRONG-CODE-0000');
  await page.getByLabel('Your full name').fill(OWNER.name);
  await page.getByLabel('Email').fill(OWNER.email);
  await page.getByLabel(/Password/).fill(OWNER.password);
  await page.getByRole('button', { name: 'Create admin account' }).click();
  await expect(page.getByText('The setup code is not correct')).toBeVisible();

  // 2. Create the first admin with the real code.
  await page.getByLabel('Setup code').fill(SETUP_CODE!);
  await page.getByRole('button', { name: 'Create admin account' }).click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('Welcome! Set up your restaurant in a few steps')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/21-getting-started.png`, fullPage: true });

  // 3. Add a waiter.
  await page.getByRole('button', { name: 'Open Staff' }).click();
  await page.getByRole('button', { name: 'Add staff member' }).click();
  await page.getByLabel('Full name').fill(WAITER.name);
  await page.getByLabel('Email').fill(WAITER.email);
  await page.getByLabel(/Initial password/).fill(WAITER.password);
  await page.getByRole('dialog').getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('cell', { name: WAITER.email })).toBeVisible();

  // 4. Add two tables, both served by the new waiter.
  await nav(page, 'Tables & waiters').click();
  for (const seats of ['4', '2']) {
    await page.getByRole('button', { name: 'Add table' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Seats').fill(seats);
    await dlg.getByLabel(/^Waiter/).selectOption({ index: 1 });
    await dlg.getByRole('button', { name: 'Add table' }).click();
    await expect(dlg).toBeHidden();
  }
  await expect(page.getByRole('cell', { name: 'T01' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'T02' })).toBeVisible();

  // 5. Add the menu waiters bill from.
  await nav(page, /^Menu$/).click();
  await expect(page.getByRole('heading', { name: 'Menu' })).toBeVisible();
  for (const d of DISHES) {
    await page.getByRole('button', { name: 'Add dish' }).click();
    const dlg = page.getByRole('dialog');
    await dlg.getByLabel('Dish name').fill(d.name);
    await dlg.getByLabel('Category').fill(d.category);
    await dlg.getByLabel(/^Price/).fill(d.price);
    await dlg.getByRole('button', { name: 'Add dish' }).click();
    await expect(dlg).toBeHidden();
    await expect(page.getByText(d.name)).toBeVisible();
  }

  // The checklist is gone once waiters, tables and dishes exist.
  await nav(page, 'Dashboard').click();
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('Welcome! Set up your restaurant in a few steps')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();

  // 6. A customer registers and books the first free slot today.
  await page.goto('/register');
  await page.getByLabel('Full name').fill(GUEST.name);
  await page.getByLabel('Email').fill(GUEST.email);
  await page.getByLabel('Password').fill(GUEST.password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Book a table' })).toBeVisible();
  await page
    .getByRole('button', { name: /^\d{2}:\d{2}/, disabled: false })
    .first()
    .click();
  await page.getByRole('button', { name: /Best fit/ }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Confirm reservation' }).click();
  await expect(page.getByRole('heading', { name: 'Your table is booked' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();

  // 7. The guest arrives: the waiter checks them in on Today's service.
  await signIn(page, WAITER.email, WAITER.password);
  await expect(page.getByRole('heading', { name: 'Service' })).toBeVisible();
  const guestRow = page.getByRole('listitem').filter({ hasText: GUEST.name });
  await expect(guestRow).toBeVisible();
  await guestRow.getByRole('button', { name: 'Check in' }).click();
  await expect(guestRow.getByText('Seated')).toBeVisible();

  // 8. The waiter bills the table from the menu; the bill opens with its QR code.
  await guestRow.getByRole('button', { name: 'New bill' }).click();
  const composer = page.getByRole('dialog');
  for (const d of DISHES) await composer.getByRole('button', { name: `Add ${d.name}` }).click();
  await composer.getByRole('button', { name: 'Issue bill · ₹430.50' }).click();
  const billDialog = page.getByRole('dialog');
  await expect(billDialog.getByRole('img', { name: 'QR code for the payment link' })).toBeVisible();
  await expect(billDialog.getByText('Scan to pay ₹430.50')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/24-bill-qr.png` });
  const payHref = await billDialog.getByRole('link', { name: /Open pay page/ }).getAttribute('href');
  expect(payHref).toMatch(/\/pay\/\d+\.[\w-]+$/);

  // 9. The guest scans the QR code with their phone: no login, just the bill and a Pay button.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const pay = await phone.newPage();
  await pay.goto(payHref!);
  await expect(pay.getByText('Demo payment')).toBeVisible();
  await pay.screenshot({ path: `${SHOTS}/25-pay-page.png` });
  await pay.getByRole('button', { name: 'Pay ₹430.50' }).click();
  await expect(pay.getByRole('heading', { name: 'Payment successful' })).toBeVisible();
  await pay.screenshot({ path: `${SHOTS}/26-pay-success.png` });
  await phone.close();

  // 10. The waiter's open bill turns paid by itself, and the guests leave.
  await expect(billDialog).toContainText('received · QR');
  await page.keyboard.press('Escape');
  await expect(guestRow.getByText('Paid ₹430.50')).toBeVisible();
  await guestRow.getByRole('button', { name: 'Guests left' }).click();
  await expect(guestRow.getByText(/^Left /)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/23-waiter-service.png`, fullPage: true });
  await page.getByRole('button', { name: 'Sign out' }).click();

  // 11. The customer sees the paid bill on their visit and the payment notification.
  await signIn(page, GUEST.email, GUEST.password);
  await nav(page, 'My reservations').click();
  await expect(page.getByText(/₹430\.50 · paid/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/27-customer-bill.png`, fullPage: true });
  await page.getByRole('button', { name: /^Notifications/ }).click();
  await expect(page.getByText('Payment received').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // 12. The sale (before GST) is on this month's dashboard.
  await signIn(page, OWNER.email, OWNER.password);
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByText('₹410.00').first()).toBeVisible();
});
