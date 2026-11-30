import { expect, test, type Page } from '@playwright/test';

const home = 'Wildcats';
const away = 'Bears';

async function createGame(page: Page) {
  await page.goto('/game/new');
  await page.getByLabel('Name').first().fill(home);
  await page.getByLabel('Name').nth(1).fill(away);
  // paste home roster
  await page.getByText(/^Roster \(0 playing/).first().click();
  await page.getByRole('button', { name: 'Paste roster' }).first().click();
  await page.getByPlaceholder(/Jane Smith/).fill('12 Jane Smith C\n9 Bob Lee D\n30 Sam Stone G\n7 Max Pay LW');
  await page.getByRole('button', { name: /Add 4 players/ }).click();
  await page.getByRole('button', { name: /Create game/ }).click();
  await expect(page.locator('.ls-top')).toContainText(home);
}

const flow = (page: Page) => page.locator('.lf');

/** Goal for the home team: the first one by tapping the rink in the centre panel, the rest with the GOAL button. */
async function scoreGoal(page: Page, num: string, viaRink = false) {
  await expect(async () => {
    if (!(await flow(page).count())) {
      if (viaRink) {
        // home is on the left, so a tap in the right-hand end is a home shot
        const box = (await page.locator('.ls-mid svg[aria-label^="Hockey rink"]').boundingBox())!;
        await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * 0.5);
      } else await page.locator('.ls-col.home .ls-btn.goal').click();
    }
    await expect(flow(page)).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 10_000 });
  await flow(page).locator('.lf-team').getByRole('button', { name: home }).click();
  if (viaRink) await flow(page).getByRole('button', { name: 'GOAL…' }).click();
  await flow(page).getByRole('button', { name: new RegExp(`^${num} `) }).first().click();
  await flow(page).getByRole('button', { name: /🚨 Save goal/ }).click();
  await expect(flow(page)).toHaveCount(0);
}

const score = (page: Page, side: 'home' | 'away') => page.locator(`.ls-score.${side}`);

/**
 * Needs a Team Admin (or coach) account with a password, in an organization:
 *   E2E_EMAIL=coach@example.test E2E_PASSWORD=… npx playwright test
 */
const EMAIL = process.env.E2E_EMAIL ?? '';
const PASSWORD = process.env.E2E_PASSWORD ?? '';

async function signIn(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  const saved = page.getByRole('button', { name: new RegExp(EMAIL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') });
  if (await saved.count()) await saved.first().click(); else await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel(/^Password/).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Games' })).toBeVisible();
}

test.skip(!EMAIL || !PASSWORD, 'set E2E_EMAIL and E2E_PASSWORD');

test('offline sign-in and scoring never lose data, sync on reconnect, parents see it live', async ({ page, context, browser }) => {
  await signIn(page);
  await createGame(page);
  // service worker must be ready before we go offline
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect(page.locator('.ls-top')).toContainText(home);

  // start clock, score online (tapping the rink)
  await page.getByRole('button', { name: 'START CLOCK' }).click();
  await scoreGoal(page, '12', true);
  await expect(score(page, 'home')).toHaveText('1');
  await expect(page.locator('.ls-sync')).toContainText('Synced', { timeout: 20_000 });

  // public link for parents: off by default, turned on from the share sheet
  await page.getByRole('button', { name: 'Share and export' }).click();
  await page.getByRole('checkbox', { name: /Public link/ }).click(); // saved on the server, then shown
  await expect(page.locator('code').first()).toContainText('/p/');
  const link = (await page.locator('code').first().textContent())!.trim();
  await page.keyboard.press('Escape');
  expect(link).toMatch(/\/p\/[\w-]{40,}$/);

  // a parent, not signed in, in a separate browser
  const vctx = await browser.newContext();
  const viewer = await vctx.newPage();
  await viewer.goto(link);
  await expect(viewer.locator('.ls-score.home')).toHaveText('1');
  await expect(viewer.locator('.syncchip')).toContainText('LIVE');
  // parents get the scoresheet, not the coaching detail
  await expect(viewer.getByRole('button', { name: 'Shots' })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Lines' })).toHaveCount(0);
  await expect(viewer.getByRole('radio', { name: 'Score' })).toHaveCount(0);

  // ---- offline: two more goals, then reload (session resumes from the device) ----
  await context.setOffline(true);
  await scoreGoal(page, '9');
  await scoreGoal(page, '7');
  await expect(score(page, 'home')).toHaveText('3');
  await expect(page.locator('.ls-sync')).toContainText(/Offline/);
  await page.reload();
  await expect(page.locator('.ls-top')).toContainText(home);
  await expect(score(page, 'home')).toHaveText('3');
  const gameUrl = page.url();

  // ---- still offline: sign out, sign back in with the password checked on the device ----
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out anyway' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await signIn(page);
  await page.goto(gameUrl);
  await expect(score(page, 'home')).toHaveText('3');
  await expect(viewer.locator('.ls-score.home')).toHaveText('1'); // not uploaded yet

  // ---- back online ----
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.ls-sync')).toContainText('Synced', { timeout: 30_000 });
  await expect(viewer.locator('.ls-score.home')).toHaveText('3', { timeout: 15_000 });
  await viewer.getByRole('button', { name: 'Log' }).click();
  await vctx.close();
});
