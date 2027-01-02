import { expect, test, type Page } from '@playwright/test';

// The sing game, the piece page's Sing mode, on the bundled Lacrymosa, with
// Chromium's fake mic (a beep, never in tune) as the singer: the flow, not
// the fairness of the scoring. Run with `--no-deps`; never against prod. No
// `permissions: ['microphone']`: with the fake UI flag the mic is granted
// already, and the grant on top made getUserMedia hang (Chromium 151).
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

const PIECE_URL = '/piece/lacrymosa';

/** Opens the piece and waits for its engraved score. */
async function openPiece(page: Page) {
	await page.goto(PIECE_URL);
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeVisible({ timeout: 30_000 });
}

/** Picks Sing in the dock and waits for the game. */
async function chooseSing(page: Page) {
	await page.getByRole('group', { name: 'Practice mode' }).getByRole('button', { name: 'Sing' }).click();
	await expect(page.getByTestId('sing-stage')).toHaveAttribute('data-ready', 'true', { timeout: 40_000 });
}

test('sings to the end of the piece in place of the score and shows the result', async ({ page }) => {
	test.setTimeout(120_000);
	// Records each getUserMedia call's audio constraints.
	await page.addInitScript(() => {
		const calls: unknown[] = [];
		(window as unknown as { __micCalls: unknown[] }).__micCalls = calls;
		const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
		navigator.mediaDevices.getUserMedia = (constraints) => {
			calls.push(constraints?.audio);
			return original(constraints);
		};
	});
	await openPiece(page);
	const header = await page.locator('header.top-bar').boundingBox();
	await chooseSing(page);

	// The game takes the score's place under the same header and dock: no
	// engraved score, no part menu or part name of its own, the drawer's voice sung.
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeHidden();
	await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeHidden();
	await expect(page.getByLabel('Your part')).toHaveCount(0);
	await expect(page.getByTestId('sing-stage')).toHaveAttribute('data-part', /soprano/i);
	await expect(page.getByRole('heading', { name: 'Lacrymosa' })).toBeVisible();
	expect(await page.locator('header.top-bar').boundingBox()).toEqual(header);
	// One settings button, the page's: Sing's settings are a section of it.
	await expect(page.getByRole('button', { name: 'Open Practice Setup' })).toHaveCount(1);
	await expect(page.getByRole('button', { name: /sing settings/i })).toHaveCount(0);

	const position = page.getByRole('slider', { name: 'Position in the piece' });
	await position.fill('0.9');
	await page.getByRole('button', { name: 'Keep singing' }).click();
	await expect(page.getByText('Microphone on')).toBeVisible();
	// The singer's own part plays, so the mic asks for echo cancellation.
	const calls = await page.evaluate(() => (window as unknown as { __micCalls: unknown[] }).__micCalls);
	expect(calls.at(-1)).toMatchObject({ echoCancellation: true, noiseSuppression: false, autoGainControl: false });
	await expect.poll(async () => Number(await position.inputValue()), { timeout: 15_000 }).toBeGreaterThan(0.91);

	// Dragging the score to the right goes back, and pauses.
	const stage = page.getByTestId('sing-stage');
	const before = Number(await position.inputValue());
	const box = (await stage.boundingBox())!;
	await page.mouse.move(box.x + 200, box.y + 40);
	await page.mouse.down();
	await page.mouse.move(box.x + 500, box.y + 40, { steps: 5 });
	await page.mouse.up();
	await expect(page.getByRole('button', { name: 'Keep singing' })).toBeVisible();
	expect(Number(await position.inputValue())).toBeLessThan(before);

	// The last notes start soon after this.
	await position.fill('0.9');
	await page.getByRole('button', { name: 'Keep singing' }).click();
	const results = page.getByTestId('sing-results');
	await expect(results).toBeVisible({ timeout: 45_000 });
	await results.getByRole('button', { name: 'Close results' }).click();
	await expect(results).toBeHidden();
});

test('loops the chosen bars round and round', async ({ page }) => {
	test.setTimeout(120_000);
	await openPiece(page);
	await chooseSing(page);

	// Sing's settings are a section of the page's Practice Setup.
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	const setup = page.getByRole('complementary', { name: 'Practice Setup' });
	await expect(setup.getByRole('heading', { name: 'Sing', exact: true })).toBeVisible();
	await expect(setup.getByRole('button', { name: 'Decrease tempo' })).toBeVisible();
	// Sing stays on the score: no Score | PDF switch while singing.
	await expect(setup.getByRole('group', { name: 'View' })).toHaveCount(0);
	await expect(setup.getByRole('button', { name: 'PDF', exact: true })).toHaveCount(0);
	await page.getByLabel('From bar').selectOption({ index: 4 });
	await page.getByLabel('To bar').selectOption({ index: 4 });
	await page.getByRole('button', { name: 'Close Practice Setup' }).last().click();
	const position = page.getByRole('slider', { name: 'Position in the piece' });
	const start = Number(await position.inputValue());
	expect(start).toBeGreaterThan(0);

	await page.getByRole('button', { name: 'Keep singing' }).click();
	await expect(page.getByText('Round 1:')).toBeVisible({ timeout: 40_000 });
	await expect(page.getByText('Round 2:')).toBeVisible({ timeout: 40_000 });
	await page.getByRole('button', { name: 'Practice loop' }).click();
	await expect(page.getByRole('button', { name: 'Keep singing' })).toBeVisible();
	await expect(page.getByText(/^Looping/)).toBeHidden();
});

test('tests the microphone in Practice Setup until it closes', async ({ page }) => {
	await openPiece(page);
	await chooseSing(page);
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	await page.getByRole('button', { name: 'Test microphone' }).click();
	await expect(page.getByRole('meter', { name: 'Microphone level' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Stop test' })).toBeVisible();
	// Closing Practice Setup ends the test.
	await page.getByRole('button', { name: 'Close Practice Setup' }).last().click();
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	await expect(page.getByRole('button', { name: 'Test microphone' })).toBeVisible();
	await expect(page.getByRole('meter', { name: 'Microphone level' })).toHaveCount(0);
});

test('follows the drawer voice, starts at the bar practised, and leaves at the bar sung', async ({ page }) => {
	await openPiece(page);
	// Halfway through in Listen mode.
	const seek = page.getByRole('slider', { name: 'Seek' });
	const end = Number(await seek.getAttribute('max'));
	await seek.fill(String(Math.round(end / 2)));
	await chooseSing(page);
	const position = page.getByRole('slider', { name: 'Position in the piece' });
	// The bar it was in, so a little before halfway.
	await expect.poll(async () => Number(await position.inputValue())).toBeGreaterThan(0.35);
	expect(Number(await position.inputValue())).toBeLessThanOrEqual(0.5);

	// The part comes from the page's Practice Setup; the game keeps its place.
	const at = Number(await position.inputValue());
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	await page.getByRole('combobox', { name: 'Your Part' }).selectOption('alto');
	await page.keyboard.press('Escape');
	await expect(page.getByTestId('sing-stage')).toHaveAttribute('data-part', /alto/i);
	expect(Math.abs(Number(await position.inputValue()) - at)).toBeLessThan(0.05);

	// Back near the start, then back to the score: it is there too.
	await position.fill('0.1');
	await page.getByRole('group', { name: 'Practice mode' }).getByRole('button', { name: 'Listen' }).click();
	await expect(page.getByTestId('sing-stage')).toHaveCount(0);
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
	const listenAt = Number(await seek.inputValue()) / end;
	expect(listenAt).toBeGreaterThan(0.05);
	expect(listenAt).toBeLessThan(0.15);
});

test('an old sing page link opens the piece in Sing mode', async ({ page }) => {
	await page.goto(`${PIECE_URL}/sing?part=alto&at=12`);
	await expect(page.getByTestId('sing-stage')).toHaveAttribute('data-ready', 'true', { timeout: 40_000 });
	await expect(page).toHaveURL(/\/piece\/lacrymosa$/);
	await expect(
		page.getByRole('group', { name: 'Practice mode' }).getByRole('button', { name: 'Sing' })
	).toHaveAttribute('aria-pressed', 'true');
});

/** Makes the microphone hear what the page itself plays, `lateMs` late: with
 * only the sung part playing, a perfect singer on a laggy device. */
async function singBackLate(page: Page, lateMs: number) {
	await page.addInitScript((seconds) => {
		let heard: MediaStream | null = null;
		const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => AudioNode;
		const taps = new WeakMap<BaseAudioContext, AudioNode>();
		AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
			if (args[0] === this.context.destination && this.context instanceof AudioContext) {
				let tap = taps.get(this.context);
				if (!tap) {
					tap = new DelayNode(this.context, { maxDelayTime: 1, delayTime: seconds });
					const out = new MediaStreamAudioDestinationNode(this.context);
					connect.call(tap, out);
					taps.set(this.context, tap);
					heard ??= out.stream;
				}
				connect.call(this, tap);
			}
			return connect.apply(this, args);
		} as typeof AudioNode.prototype.connect;
		navigator.mediaDevices.getUserMedia = async () => heard!.clone();
	}, lateMs / 1000);
}

const timingNotice = (page: Page) => page.getByText('Timing adjusted for your next run.');
const storedTiming = (page: Page) =>
	page.evaluate(() => JSON.parse(localStorage.getItem('divisi:sing-settings') ?? '{}').timingMs ?? 0);

/** Opens Sing with only the soprano, the sung part, playing. */
async function openSoloSoprano(page: Page) {
	await openPiece(page);
	await chooseSing(page);
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	const setup = page.getByRole('complementary', { name: 'Practice Setup' });
	await setup.getByRole('group', { name: 'Mix' }).getByRole('button', { name: 'Custom' }).click();
	for (const slider of await setup.getByRole('slider', { name: /balance/i }).all()) {
		const own = /soprano/i.test((await slider.getAttribute('aria-label')) ?? '');
		await slider.fill(own ? '1' : '0');
	}
	await page.keyboard.press('Escape');
}

/** Sings the same stretch for a while, then pauses. */
async function singAStretch(page: Page) {
	await page.getByRole('slider', { name: 'Position in the piece' }).fill('0.1');
	await page.getByRole('button', { name: 'Keep singing' }).click();
	await expect(page.getByText('Microphone on')).toBeVisible();
	await page.waitForTimeout(18_000);
	await page.getByRole('button', { name: 'Pause', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Keep singing' })).toBeVisible();
}

test('sets the timing by itself after a late run, once', async ({ page }) => {
	test.setTimeout(120_000);
	await singBackLate(page, 250);
	await openSoloSoprano(page);
	await singAStretch(page);
	await expect(timingNotice(page)).toBeVisible();
	const timing = await storedTiming(page);
	expect(timing).toBeGreaterThan(150);
	expect(timing).toBeLessThan(400);

	// The next run is on time, so there is nothing more to change.
	await singAStretch(page);
	expect(await storedTiming(page)).toBe(timing);
	await expect(timingNotice(page)).toBeHidden();
});

test('Undo puts the timing back and leaves it alone', async ({ page }) => {
	test.setTimeout(120_000);
	await singBackLate(page, 250);
	await openSoloSoprano(page);
	await singAStretch(page);
	await expect(timingNotice(page)).toBeVisible();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(timingNotice(page)).toBeHidden();
	expect(await storedTiming(page)).toBe(0);

	await singAStretch(page);
	expect(await storedTiming(page)).toBe(0);
	await expect(timingNotice(page)).toBeHidden();
});
