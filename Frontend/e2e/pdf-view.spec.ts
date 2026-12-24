import { expect, test } from '@playwright/test';

// The piece page's own PDF pane, on the bundled demo (no Backend needed).
test.use({
	storageState: { cookies: [], origins: [] },
	viewport: { width: 834, height: 1194 },
	deviceScaleFactor: 2
});

test('draws sharp pages, and only those near the screen', async ({ page }) => {
	await page.goto('/piece/lacrymosa');
	await page.getByRole('button', { name: 'Open Practice Setup' }).click();
	await page.locator('.segmented button', { hasText: 'PDF' }).first().click();
	await page.locator('.menu-backdrop').click({ position: { x: 5, y: 600 } });
	const canvases = page.locator('.pdf-container canvas');
	const sharpness = (index: number) =>
		canvases.nth(index).evaluate((el: HTMLCanvasElement) => el.width / el.getBoundingClientRect().width);

	await expect.poll(() => sharpness(0), { timeout: 30_000 }).toBeCloseTo(2, 1);
	const last = (await canvases.count()) - 1;
	expect(await sharpness(last)).toBe(0);

	// Scrolling there draws it, and gives the middle pages' memory back.
	await page.locator('.pdf-container').evaluate((el) => el.scrollTo(0, el.scrollHeight));
	await expect.poll(() => sharpness(last)).toBeCloseTo(2, 1);
	expect(await sharpness(2)).toBe(0);

	await page.locator('.pdf-view').getByRole('button', { name: 'Zoom in' }).click();
	await expect.poll(() => sharpness(0)).toBeCloseTo(2, 1);
});
