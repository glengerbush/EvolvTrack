import { chromium, expect, test, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Native IndexedDB inspection also works in the compiled PWA, without exposing
// development imports or replacing any application storage code.
async function storedRows(page: Page, table: string) {
  return page.evaluate((table) => new Promise<Record<string, any>[]>((resolve, reject) => {
    const request = indexedDB.open('evolvtrack');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(table);
      const rows = tx.objectStore(table).getAll();
      tx.oncomplete = () => { db.close(); resolve(rows.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }), table);
}

// Insert a known history into the app's actual database, without 200 UI submissions.
async function seedEntries(page: Page, count: number) {
  await page.evaluate(count => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('evolvtrack');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('entries', 'readwrite');
      for (let i = 0; i < count; i++) {
        const createdAt = new Date(Date.UTC(2024, 0, i + 1)).toISOString();
        tx.objectStore('entries').put({
          id: `saved-${i}`, date: createdAt.slice(0, 10), wellness: 4, symptoms: [],
          createdAt, updatedAt: createdAt,
        });
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), count);
}

test('Continue offline preserves an existing local history', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Log In / Sign Up' }).first().click();
  await expect(page.locator('#login-identifier')).toBeVisible();
  await seedEntries(page, 200);
  const original = await storedRows(page, 'entries');
  expect(original).toHaveLength(200);
  await page.goBack();
  await page.getByRole('button', { name: 'Continue offline' }).first().click();
  await expect(page.getByRole('button', { name: 'Add input row' })).toBeVisible();
  expect(await storedRows(page, 'entries')).toEqual(original);
});

test('a failed password request offers a way into the local tracker', async ({ page }) => {
  await page.route('**/auth/v1/token?grant_type=password', route => route.abort('internetdisconnected'));
  await page.goto('/auth');
  await page.locator('#login-identifier').fill('offline@example.invalid');
  await page.locator('#login-password').fill('test-password');
  await page.getByRole('button', { name: 'Log in with password' }).click();
  await expect(page.getByRole('status')).toContainText('Couldn’t reach the account service');
  await page.getByRole('link', { name: 'Continue without an account' }).click();
  await expect(page.getByRole('button', { name: 'Add input row' })).toBeVisible();
});

test('offline edits and deletion survive a full PWA restart and reconnect', async ({ baseURL }) => {
  test.setTimeout(90000);
  const profile = await mkdtemp(join(tmpdir(), 'evolvtrack-pwa-'));
  const options = {
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH ?? '/usr/bin/chromium',
    viewport: { width: 390, height: 844 },
  };
  let context = await chromium.launchPersistentContext(profile, options);
  const pageErrors: string[] = [];
  const watchErrors = (page: Page) => page.on('pageerror', error => pageErrors.push(error.message));
  try {
    let page = context.pages()[0];
    watchErrors(page);
    await page.goto(`${baseURL}/app#health`);
    await expect(page.getByRole('button', { name: 'Add input row' })).toBeVisible();
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise<void>(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
    });
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Add input row' })).toBeVisible();
    await page.getByRole('button', { name: 'Add input row' }).click();
    let card = page.locator('tr.mobile-card-editing');
    await card.locator('td.wellness input').fill('7');
    await card.getByRole('button', { name: /Open symptoms.*picker/i }).click();
    await card.getByRole('option', { name: 'Nausea', exact: true }).click();
    await card.locator('textarea.notes-input').fill('Created offline');
    await card.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await storedRows(page, 'entries'))[0]?.wellness).toBe(7);
    await page.getByRole('button', { name: /Edit entry for/ }).click();
    await card.locator('td.wellness input').fill('9');
    await card.locator('textarea.notes-input').fill('Edited offline');
    await card.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(async () => (await storedRows(page, 'entries'))[0]?.wellness).toBe(9);
    const entry = (await storedRows(page, 'entries'))[0];
    const pending = (await storedRows(page, 'outbox')).find(row => row.entityId === entry.id);
    expect(pending).toMatchObject({ op: 'upsert', payload: { wellness: 9, symptoms: ['Nausea'], notes: 'Edited offline' } });

    // A new browser process with the same profile, already offline at launch.
    await context.close();
    context = await chromium.launchPersistentContext(profile, { ...options, offline: true });
    page = context.pages()[0];
    watchErrors(page);
    await page.goto(`${baseURL}/auth`); // installed PWA start_url
    await expect(page).toHaveURL(/\/app(?:#health)?$/);
    await expect(page.getByText('Edited offline', { exact: true })).toBeVisible();
    expect((await storedRows(page, 'outbox')).find(row => row.entityId === entry.id)).toEqual(pending);
    await page.getByRole('button', { name: /Edit entry for/ }).click();
    card = page.locator('tr.mobile-card-editing');
    await card.getByRole('button', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this row?' });
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => storedRows(page, 'entries')).toEqual([]);
    const deleted = (await storedRows(page, 'outbox')).find(row => row.entityId === entry.id);
    expect(deleted).toMatchObject({ op: 'delete', payload: null });
    expect((await storedRows(page, 'deletions')).find(row => row.entityId === entry.id)).toBeDefined();

    await context.close();
    context = await chromium.launchPersistentContext(profile, { ...options, offline: true });
    page = context.pages()[0];
    watchErrors(page);
    await page.goto(`${baseURL}/app#health`);
    await expect(page.getByRole('button', { name: 'Add input row' })).toBeVisible();
    await expect(page.getByText('Edited offline', { exact: true })).toHaveCount(0);
    expect(await storedRows(page, 'entries')).toEqual([]);
    expect((await storedRows(page, 'outbox')).find(row => row.entityId === entry.id)).toEqual(deleted);
    await context.setOffline(false);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Add input row' })).toBeVisible();
    expect(await storedRows(page, 'entries')).toEqual([]);
    // Signed-out users retain pending work until they sign in to sync.
    expect((await storedRows(page, 'outbox')).find(row => row.entityId === entry.id)).toEqual(deleted);
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

for (const entryCount of [0, 200]) {
  test(`returning account with ${entryCount} entries resumes after seven days offline and refreshes on reconnect`, async ({ page, context, baseURL }) => {
    test.setTimeout(60_000);
    const user = { id: '00000000-0000-4000-8000-000000000001', email: 'offline@example.invalid' };
    let offline = false;
    let passwordRequests = 0;
    let refreshed = false;
    await context.routeWebSocket('**/realtime/**', () => {});
    await context.route('**/auth/v1/**', async route => {
      if (offline) return route.abort('internetdisconnected');
      const url = new URL(route.request().url());
      if (url.pathname.endsWith('/user')) return route.fulfill({ json: user });
      const grant = url.searchParams.get('grant_type');
      if (grant === 'password') passwordRequests++;
      else if (grant === 'refresh_token') {
        expect(route.request().postDataJSON().refresh_token).toBe('saved-refresh');
        refreshed = true;
      } else return route.abort();
      await route.fulfill({ json: {
        user, access_token: 'fixture-access', refresh_token: refreshed ? 'renewed' : 'saved-refresh',
        token_type: 'bearer', expires_in: 3600,
      } });
    });
    await context.route('**/rest/v1/**', route => route.fulfill({ json: [] }));

    await page.goto('/auth');
    await page.locator('#login-identifier').fill(user.email);
    await page.locator('#login-password').fill('test-password');
    await page.getByRole('button', { name: 'Log in with password' }).click();
    await expect(page).toHaveURL(/\/app/);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise<void>(resolve => {
        navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true });
      });
    });
    if (entryCount) await seedEntries(page, entryCount);
    const original = await storedRows(page, 'entries');
    expect(original).toHaveLength(entryCount);

    await page.close();
    offline = true;
    await context.setOffline(true);
    const reopened = await context.newPage();
    await reopened.clock.setSystemTime(Date.now() + 7 * 86400_000);
    await reopened.addInitScript(() => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('#login-identifier')) sessionStorage.setItem('login-form-rendered', 'true');
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await reopened.goto(`${baseURL}/auth`);
    await expect(reopened).toHaveURL(/\/app/);
    await expect(reopened.getByRole('button', { name: 'Add input row' })).toBeVisible();

    expect(await reopened.evaluate(() => sessionStorage.getItem('login-form-rendered'))).toBeNull();
    expect(await storedRows(reopened, 'entries')).toEqual(original);

    offline = false;
    await context.setOffline(false);
    await expect(reopened.getByRole('button', { name: 'Log out', exact: true })).toBeVisible({ timeout: 45_000 });
    expect(refreshed).toBe(true);
    expect(passwordRequests).toBe(1);
  });
}
