import { expect, test, type Page } from '@playwright/test';

// Pitch mode's sing-along on the bundled Lacrymosa demo, with Chromium's fake
// mic (a synthetic beep, never in tune with the piece) standing in for a
// singer. Checks the run's flow, not the verdicts' fairness: Start asks for
// the mic and starts playback, notes get judged as they pass, Stop pauses
// and leaves a last-run line. No `permissions: ['microphone']`: with the
// fake UI flag it grants the mic already, and the grant on top made
// getUserMedia hang (Chromium 151). Local dev only (`--no-deps`, as in
// `step-mode.spec.ts`); never against prod.
test.use({
	storageState: { cookies: [], origins: [] },
	launchOptions: {
		args: [
			'--autoplay-policy=no-user-gesture-required',
			'--use-fake-device-for-media-stream',
			'--use-fake-ui-for-media-stream'
		]
	}
});

const PIECE_URL = '/piece/lacrymosa?renderer=engine';

/** "3 of 7 in tune so far" -> [3, 7]. */
function parseCount(text: string | null): [number, number] | null {
	const match = (text ?? '').match(/(\d+) of (\d+)/);
	return match ? [Number(match[1]), Number(match[2])] : null;
}

test('sings along a real piece with a fake mic', async ({ page }) => {
	test.setTimeout(90_000);
	await page.goto(PIECE_URL);
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeVisible({ timeout: 30_000 });

	const modes = page.getByRole('group', { name: 'Practice mode' });
	await modes.getByRole('button', { name: 'Pitch' }).click();
	const submodes = page.getByRole('group', { name: 'Pitch practice' });
	await expect(submodes.getByRole('button', { name: 'Sing along' })).toHaveAttribute('aria-pressed', 'true');

	const panel = page.getByTestId('pitch-panel');
	await expect(panel).toHaveAttribute('data-submode', 'sing');
	await expect(panel).toContainText('Headphones');
	await page.getByRole('button', { name: 'Start singing' }).click();

	// Mic granted, playback running, the needle showing.
	await expect(panel).toHaveAttribute('data-mic', 'listening');
	await expect(page.getByTestId('pitch-tuner')).toBeVisible();
	await expect.poll(() => page.evaluate(() => document.querySelector('audio')?.paused)).toBe(false);

	// Notes get judged as they pass (the soprano comes in after the intro).
	await expect
		.poll(async () => parseCount(await page.getByTestId('sing-count').textContent())?.[1] ?? 0, { timeout: 45_000 })
		.toBeGreaterThan(0);

	await page.getByRole('button', { name: 'Stop', exact: true }).click();
	await expect(panel).toHaveAttribute('data-mic', 'prompt');
	await expect(page.getByTestId('sing-last-run')).toBeVisible();
	await expect.poll(() => page.evaluate(() => document.querySelector('audio')?.paused)).toBe(true);

	// The judged notes are inked on the score in verdict colours (the beep is
	// never in tune, so at least some red; light theme's red is #dc2626).
	expect(await countInk(page, [220, 38, 38])).toBeGreaterThan(0);

	// Wait for note is today's mode, unchanged.
	await submodes.getByRole('button', { name: 'Wait for note' }).click();
	await expect(panel).toHaveAttribute('data-submode', 'wait');
	await expect(page.getByRole('button', { name: 'Start listening' })).toBeVisible();
	// Switching drops the verdicts, and their ink with them.
	expect(await countInk(page, [220, 38, 38])).toBe(0);
});

/** Pixels within a small distance of `rgb` on the score canvases, over the
 * whole score: the canvases only paint what is in view, so this scrolls the
 * score area through top to bottom, counting at each stop. */
function countInk(page: Page, rgb: [number, number, number]): Promise<number> {
	return page.evaluate(async (target) => {
		const scroller = document.querySelector<HTMLElement>('.score-area');
		if (!scroller) return 0;
		const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		let count = 0;
		for (let top = 0; top < scroller.scrollHeight; top += Math.max(100, scroller.clientHeight / 2)) {
			scroller.scrollTo(0, top);
			await frame();
			for (const canvas of document.querySelectorAll<HTMLCanvasElement>('[data-renderer="engine"] canvas')) {
				const ctx = canvas.getContext('2d');
				if (!ctx || canvas.width === 0 || canvas.height === 0) continue;
				const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
				for (let i = 0; i < data.length; i += 4) {
					const distance = Math.abs(data[i] - target[0]) + Math.abs(data[i + 1] - target[1]) + Math.abs(data[i + 2] - target[2]);
					if (distance < 30) count++;
				}
			}
		}
		return count;
	}, rgb);
}
