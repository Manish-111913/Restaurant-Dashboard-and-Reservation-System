/** Test database location + the safety guard that protects development data (D9 rule 4, D10 rule 9). */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://restaurant_test:restaurant_test_password@127.0.0.1:55433/restaurant_test';

export function assertTestDatabase(url: string): void {
  const name = new URL(url).pathname.replace(/^\//, '');
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to run tests against database "${name}": its name must end with "_test".`);
  }
}
