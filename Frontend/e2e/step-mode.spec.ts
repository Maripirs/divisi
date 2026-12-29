import { expect, test, type Page } from '@playwright/test';

// Step mode on a real piece: the bundled Lacrymosa demo (SATB + piano),
// drawn by notation-engine, the only score renderer. Bundled, so it needs
// no Backend: the test runs logged out, which also keeps it independent of
// whichever Backend `auth.setup.ts` hits.
test.use({ storageState: { cookies: [], origins: [] } });

const PIECE_URL = '/piece/lacrymosa';

/** "3 / 104" -> [3, 104]. */
async function stepCount(page: Page): Promise<[number, number]> {
	const text = (await page.getByTestId('step-count').textContent()) ?? '';
	const match = text.match(/(\d+)\s*\/\s*(\d+)/);
	expect(match, `unexpected step counter "${text}"`).not.toBeNull();
	return [Number(match![1]), Number(match![2])];
}

/** Where the cursor bar sits in the score's own coordinates (its inline
 * `left`/`top`), which a follow-scroll does not change. */
async function cursorBox(page: Page): Promise<{ x: number; y: number }> {
	const bar = page.locator('[data-renderer="engine"] .cursor-bar');
	await expect(bar, 'no practice cursor bar on the score').toBeVisible();
	return bar.evaluate((el: HTMLElement) => ({ x: parseFloat(el.style.left), y: parseFloat(el.style.top) }));
}

test('steps a real piece forward and back in Step mode', async ({ page }) => {
	// The `<audio>` bridge, which desktops no longer get by default: its
	// element is what shows below that a replay sounds.
	await page.goto(`${PIECE_URL}?audio=bridge`);
	// The engine view has laid the score out once its canvas is there.
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeVisible({ timeout: 30_000 });

	const modes = page.getByRole('group', { name: 'Practice mode' });
	await expect(modes.getByRole('button', { name: 'Sing' })).toBeEnabled();
	await modes.getByRole('button', { name: 'Step' }).click();
	await expect(modes.getByRole('button', { name: 'Step' })).toHaveAttribute('aria-pressed', 'true');

	// Step mode swaps the transport for previous / replay / next.
	await expect(page.getByRole('button', { name: 'Play', exact: true })).toHaveCount(0);
	const previous = page.getByRole('button', { name: 'Previous note' });
	const next = page.getByRole('button', { name: 'Next note' });
	await expect(page.getByRole('button', { name: 'Play this note again' })).toBeEnabled();

	// One part at a time: the singer's own from the Practice Setup drawer
	// (Soprano by default), with no picker of its own.
	await expect(page.getByRole('combobox', { name: 'Part to step through' })).toHaveCount(0);
	await expect(page.getByRole('checkbox', { name: 'Hear others' })).toBeVisible();

	const [first, total] = await stepCount(page);
	expect(first).toBe(1);
	expect(total).toBeGreaterThan(50);
	await expect(previous).toBeDisabled();
	const startBox = await cursorBox(page);

	// Replay sounds the step: the player's `<audio>` element (which carries
	// the synth's output) starts. The sound itself is not checked.
	await page.getByRole('button', { name: 'Play this note again' }).click();
	await expect.poll(() => page.evaluate(() => document.querySelector('audio')?.paused)).toBe(false);

	// Buttons.
	await next.click();
	await next.click();
	expect(await stepCount(page)).toEqual([3, total]);
	await expect(previous).toBeEnabled();
	const movedBox = await cursorBox(page);
	expect(movedBox.x !== startBox.x || movedBox.y !== startBox.y, 'practice cursor did not move').toBe(true);

	// Arrow keys move the practice cursor, even with focus left on a button.
	await page.keyboard.press('ArrowRight');
	expect(await stepCount(page)).toEqual([4, total]);
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	expect(await stepCount(page)).toEqual([2, total]);
	await previous.click();
	expect(await stepCount(page)).toEqual([1, total]);
	await expect(previous).toBeDisabled();
	const backBox = await cursorBox(page);
	expect([backBox.x, backBox.y]).toEqual([startBox.x, startBox.y]);

	// Hearing the other parts still walks the singer's own steps.
	await page.getByRole('checkbox', { name: 'Hear others' }).check();
	await next.click();
	expect(await stepCount(page)).toEqual([2, total]);

	// Changing the voice in the drawer walks that part instead.
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	// Step stays on the score: no Score | PDF switch while stepping.
	const setup = page.getByRole('complementary', { name: 'Practice Setup' });
	await expect(setup.getByRole('group', { name: 'View' })).toHaveCount(0);
	await expect(setup.getByRole('button', { name: 'PDF', exact: true })).toHaveCount(0);
	await page.getByRole('combobox', { name: 'Your Part' }).selectOption('alto');
	await page.keyboard.press('Escape');
	await expect.poll(async () => (await stepCount(page))[1]).not.toBe(total);

	// Back to Listen: the transport returns.
	await modes.getByRole('button', { name: 'Listen' }).click();
	await expect(page.getByTestId('step-count')).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
});

test('ignores the retired renderer switch in old links', async ({ page }) => {
	// `?renderer=osmd` used to pick OpenSheetMusicDisplay. It is gone, so an
	// old link still opens the engine view, Practice modes and all.
	// The dev server has no service worker to register; that rejection is
	// not this page's doing.
	const errors: string[] = [];
	page.on('pageerror', (error) => {
		if (!error.message.includes('ServiceWorker')) errors.push(error.message);
	});
	await page.goto(`${PIECE_URL}?renderer=osmd`);
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeVisible({ timeout: 30_000 });
	await expect(page.getByRole('group', { name: 'Practice mode' })).toBeVisible();
	expect(errors).toEqual([]);
});
