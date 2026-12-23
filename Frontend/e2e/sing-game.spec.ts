import { expect, test } from '@playwright/test';

// The sing game on the bundled Lacrymosa, with Chromium's fake mic (a beep,
// never in tune) as the singer: the flow, not the fairness of the scoring.
// Run with `--no-deps`; never against prod. See `sing-along.spec.ts` for why
// there is no `permissions: ['microphone']`.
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
	await page.goto('/piece/lacrymosa/sing');
	const stage = page.getByTestId('sing-stage');
	await expect(stage).toHaveAttribute('data-ready', 'true', { timeout: 40_000 });

	const position = page.getByRole('slider', { name: 'Position in the piece' });
	await position.fill('0.9');
	await page.getByRole('button', { name: 'Keep singing' }).click();
	await expect(page.getByText('Microphone on')).toBeVisible();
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
