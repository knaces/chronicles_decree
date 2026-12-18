import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// One happy-path smoke against the dev mock: login -> seeded chat -> send/stream/stop -> settings save -> popout load.
// The mock streams a reply in ~170 ms, so a locator poll for the transient Stop control can miss it.
// A MutationObserver records the live state and clicks the real Stop button when it renders; settled state is
// asserted through Playwright locators (no sleeps).
const MESSAGE_TEXT = 'Playwright smoke message';

type SmokeState = { sawLive: boolean; sawStop: boolean };

async function dismissTourIfPresent(page: Page): Promise<void> {
  const skip = page.getByRole('button', { name: 'Skip tour' });
  try {
    await skip.click({ timeout: 2000 });
  } catch {
    // The first-launch tour is optional; absence (pref already seen) is fine.
  }
}

test('happy path: login, send/stream/stop, settings save, popout load', async ({ page, context }) => {
  await page.goto('/login');
  await page.locator('#auth-username').fill('admin');
  await page.locator('#auth-password').fill('admin');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await dismissTourIfPresent(page);

  const chatRow = page.locator('li.chat-row', { hasText: 'The Tavern Meeting' });
  await expect(chatRow).toBeVisible();
  await chatRow.getByRole('button', { name: 'Resume' }).click();
  await expect(page).toHaveURL(/\/chat\/c1$/);
  await expect(page.getByRole('heading', { name: 'The Tavern Meeting', exact: true })).toBeVisible();

  const composer = page.getByRole('textbox', { name: 'Message text' });
  await expect(composer).toBeVisible();
  const log = page.getByRole('log', { name: 'Chat history' });

  await page.evaluate(() => {
    const state: SmokeState = { sawLive: false, sawStop: false };
    (window as unknown as { __smoke?: SmokeState }).__smoke = state;
    let clicked = false;
    const scan = () => {
      if (document.querySelector('section[aria-label="Live generation"]')) state.sawLive = true;
      const stop = document.querySelector<HTMLButtonElement>('.composer__primary[aria-label="Stop"]');
      if (stop) {
        state.sawStop = true;
        if (!clicked && !stop.disabled) {
          clicked = true;
          stop.click();
        }
      }
    };
    scan();
    new MutationObserver(scan).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-label', 'disabled', 'aria-busy'],
    });
  });

  await composer.fill(MESSAGE_TEXT);
  await page.getByRole('button', { name: 'Send', exact: true }).click();

  await expect(log.getByText(MESSAGE_TEXT, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
  await expect(log).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('section[aria-label="Live generation"]')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Generation finished' })).toBeVisible();
  const observed = await page.evaluate(
    () => (window as unknown as { __smoke?: SmokeState }).__smoke,
  );
  expect(observed?.sawLive).toBe(true);
  expect(observed?.sawStop).toBe(true);

  await page.goto('/settings/scroll');
  const loreTokens = page.getByRole('spinbutton', { name: 'Lore tokens', exact: true });
  await expect(loreTokens).toBeVisible();
  const nextTokens = Number(await loreTokens.inputValue()) + 1;
  await loreTokens.fill(String(nextTokens));
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
  const saveButton = page.getByRole('button', { name: 'Save scroll settings', exact: true });
  await saveButton.click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(saveButton).toBeDisabled();

  const popout = await context.newPage();
  await popout.goto('/popout/party?chat=c1');
  await expect(popout.getByRole('link', { name: 'Back to app' })).toBeVisible();
  const party = popout.getByRole('region', { name: 'Party panel' });
  await expect(party).toBeVisible();
  await expect(party.getByText('Mara Vell', { exact: true })).toBeVisible();
  await popout.close();
});
