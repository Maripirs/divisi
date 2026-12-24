import { expect, test } from '@playwright/test';

// The sing game on the bundled Lacrymosa, with Chromium's fake mic (a beep,
// never in tune) as the singer: the flow, not the fairness of the scoring.
// Run with `--no-deps`; never against prod. No `permissions:
// ['microphone']`: with the fake UI flag the mic is granted already, and the
// grant on top made getUserMedia hang (Chromium 151).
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

test('sings to the end of the piece and shows the result', async ({ page }) => {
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
	await page.goto('/piece/lacrymosa/sing');
	const stage = page.getByTestId('sing-stage');
	await expect(stage).toHaveAttribute('data-ready', 'true', { timeout: 40_000 });

	const position = page.getByRole('slider', { name: 'Position in the piece' });
	await position.fill('0.9');
	await page.getByRole('button', { name: 'Keep singing' }).click();
	await expect(page.getByText('Microphone on')).toBeVisible();
	// The singer's own part plays, so the mic asks for echo cancellation.
	const calls = await page.evaluate(() => (window as unknown as { __micCalls: unknown[] }).__micCalls);
	expect(calls.at(-1)).toMatchObject({ echoCancellation: true, noiseSuppression: false, autoGainControl: false });
	await expect.poll(async () => Number(await position.inputValue()), { timeout: 15_000 }).toBeGreaterThan(0.91);

	// Dragging the score to the right goes back, and pauses.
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
	await page.goto('/piece/lacrymosa/sing');
	await expect(page.getByTestId('sing-stage')).toHaveAttribute('data-ready', 'true', { timeout: 40_000 });

	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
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

test('opens from the piece page and back', async ({ page }) => {
	await page.goto('/piece/lacrymosa');
	await page.getByRole('link', { name: 'Sing', exact: true }).click();
	await expect(page).toHaveURL(/\/piece\/lacrymosa\/sing$/);
	await page.getByRole('button', { name: 'Back to the piece' }).click();
	await expect(page).toHaveURL(/\/piece\/lacrymosa$/);
});

test('opens from Pitch mode on the drawer voice and the bar practised there', async ({ page }) => {
	await page.goto('/piece/lacrymosa?renderer=engine');
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeVisible({ timeout: 30_000 });
	// The part comes from the drawer: Pitch mode has no picker of its own.
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	await page.getByRole('combobox', { name: 'Your Part' }).selectOption('alto');
	await page.keyboard.press('Escape');
	await page.getByRole('group', { name: 'Practice mode' }).getByRole('button', { name: 'Pitch' }).click();
	// Pitch mode itself waits for each note.
	await expect(page.getByRole('button', { name: 'Start listening' })).toBeVisible();
	await expect(page.getByRole('combobox', { name: 'Part to step through' })).toHaveCount(0);

	await page.getByRole('link', { name: 'Sing along' }).click();
	await expect(page).toHaveURL(/\/piece\/lacrymosa\/sing\?/);
	await expect(page.getByTestId('sing-stage')).toHaveAttribute('data-ready', 'true', { timeout: 40_000 });
	await expect(page.getByLabel('Your part').locator('option:checked')).toHaveText(/alto/i);
	// The alto's first note comes after a rest, so not at the very start.
	expect(Number(await page.getByRole('slider', { name: 'Position in the piece' }).inputValue())).toBeGreaterThan(0);
});
