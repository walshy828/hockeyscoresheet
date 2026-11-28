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

test('offline scoring never loses data, syncs on reconnect, viewer sees it live', async ({ page, context, browser, request }) => {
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

  // find view token via the share sheet link
  await page.getByRole('button', { name: 'Share and export' }).click();
  const link = (await page.locator('code').first().textContent())!.trim();
  await page.keyboard.press('Escape');
  const token = link.split('/v/')[1];
  const api = (await request.get(`/api/view/${token}`)).json();
  expect((await api).events.filter((e: any) => e.type === 'goal')).toHaveLength(1);

  // open a viewer in a separate context
  const vctx = await browser.newContext();
  const viewer = await vctx.newPage();
  await viewer.goto(`/v/${token}`);
  await expect(viewer.locator('.ls-score.home')).toHaveText('1');
  await expect(viewer.locator('.syncchip')).toContainText('LIVE');

  // ---- go offline: score two more goals + a shot, then reload the page ----
  await context.setOffline(true);
  await scoreGoal(page, '9');
  await scoreGoal(page, '7');
  await expect(score(page, 'home')).toHaveText('3');
  await expect(page.locator('.ls-sync')).toContainText(/Offline/);
  await page.reload(); // app shell + data must come from the device
  await expect(page.locator('.ls-top')).toContainText(home);
  await expect(score(page, 'home')).toHaveText('3');
  // viewer hasn't seen them yet
  await expect(viewer.locator('.ls-score.home')).toHaveText('1');

  // ---- back online ----
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.ls-sync')).toContainText('Synced', { timeout: 30_000 });
  const after = await (await request.get(`/api/view/${token}`)).json();
  expect(after.events.filter((e: any) => e.type === 'goal')).toHaveLength(3);
  await expect(viewer.locator('.ls-score.home')).toHaveText('3', { timeout: 15_000 });

  // viewer tabs work
  await viewer.getByRole('button', { name: 'Shots' }).click();
  await expect(viewer.locator('svg[aria-label^="Hockey rink"]')).toBeVisible();
  await viewer.getByRole('button', { name: 'Faceoffs' }).click();
  await viewer.getByRole('button', { name: 'Ice time' }).click();
  await viewer.getByRole('button', { name: 'Lines' }).click();
  await expect(viewer.getByText('Lines & units')).toBeVisible();
  await viewer.getByRole('button', { name: 'Insights' }).click();
  await vctx.close();
});
