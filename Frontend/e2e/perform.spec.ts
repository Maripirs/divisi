import { expect, test, type Page } from '@playwright/test';

// The performance view on a made-up set list: its data and markup are
// answered here and its files are the bundled demo piece, so like Step mode's
// test this needs no Backend and runs logged out.
test.use({
	storageState: { cookies: [], origins: [] },
	viewport: { width: 834, height: 1194 },
	deviceScaleFactor: 2
});

const DEMO = 'static/fixtures/demo/Mozart_Lacrymosa_from_Requiem_SATB_with_piano';

const item = (id: string, title: string, has_music: boolean) => ({
	id,
	piece_id: id,
	title,
	composer: 'Mozart',
	version_id: `${id}-v1`,
	has_music,
	has_pdf: true,
	archived: false
});

/** Every mark the page has saved, as the Backend would hold them. */
async function openSetList(page: Page): Promise<{ marks: Map<string, Record<string, unknown>> }> {
	const marks = new Map<string, Record<string, unknown>>();
	await page.route('**/perform/set-1/data', (route) =>
		route.fulfill({
			json: {
				userId: 'singer-1',
				isAdmin: false,
				groupName: 'Test Choir',
				setList: {
					id: 'set-1',
					group_id: 'group-1',
					name: 'Christmas concert',
					created_at: '2026-01-01T00:00:00Z',
					items: [item('first', 'First piece', true), item('second', 'Second piece', false)]
				}
			}
		})
	);
	await page.route(/\/piece\/[^/]+\/pdf\?v=/, (route) => route.fulfill({ path: `${DEMO}.pdf` }));
	await page.route(/\/piece\/[^/]+\/file\?v=/, (route) => route.fulfill({ path: `${DEMO}.musicxml` }));
	await page.route(/\/piece\/[^/]+\/markup/, async (route) => {
		const request = route.request();
		if (request.method() === 'POST') {
			const mark = request.postDataJSON() as Record<string, unknown>;
			marks.set(String(mark.id), mark);
			return route.fulfill({ status: 201, json: { created_at: '2026-01-01T00:00:00Z', ...mark } });
		}
		if (request.method() === 'DELETE') {
			marks.delete(new URL(request.url()).pathname.split('/').pop()!);
			return route.fulfill({ status: 204 });
		}
		return route.fulfill({ json: [] });
	});
	await page.goto('/perform/set-1');
	await expect(counter(page)).toHaveText(/^1 \/ \d+$/, { timeout: 30_000 });
	return { marks };
}

const counter = (page: Page) => page.locator('.perform nav > span');
const heading = (page: Page) => page.locator('.perform .heading strong');
/** The controls hide on a page turn; a tap in the middle brings them back. */
const showControls = (page: Page) => page.mouse.click(417, 600);
const shownStrokes = (page: Page) => page.locator('.piece:not(.hidden) .markup-layer path');

test('turns pages by tap and pedal, and runs on into the next piece', async ({ page }) => {
	await openSetList(page);
	const pages = Number((await counter(page).textContent())!.split('/')[1]);

	await page.mouse.click(780, 600);
	await expect(page.locator('.perform header')).toHaveCount(0);
	await showControls(page);
	await expect(counter(page)).toHaveText(`2 / ${pages}`);

	await page.keyboard.press('PageUp');
	for (let i = 0; i < pages; i++) await page.keyboard.press('PageDown');
	await showControls(page);
	await expect(heading(page)).toHaveText('Second piece');
	await expect(counter(page)).toHaveText(/^1 \//);

	// And back, onto the last page.
	await page.keyboard.press('PageUp');
	await showControls(page);
	await expect(heading(page)).toHaveText('First piece');
	await expect(counter(page)).toHaveText(`${pages} / ${pages}`);
});

test('the on-screen arrows turn the page and keep the controls up', async ({ page }) => {
	await openSetList(page);
	const pages = Number((await counter(page).textContent())!.split('/')[1]);

	await page.getByRole('button', { name: 'Next page' }).click();
	await expect(page.locator('.perform header')).toHaveCount(1);
	await expect(counter(page)).toHaveText(`2 / ${pages}`);

	await page.getByRole('button', { name: 'Previous page' }).click();
	await expect(counter(page)).toHaveText(`1 / ${pages}`);

	// The music starts below the top bar, not under it.
	const header = (await page.locator('.perform header').boundingBox())!;
	const stage = (await page.locator('.perform .stage').boundingBox())!;
	expect(stage.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
});

test('the top bar has a labelled way into the pen, and back out', async ({ page }) => {
	await openSetList(page);
	await page.getByRole('button', { name: 'Draw', exact: true }).click();
	await expect(page.locator('.perform header')).toHaveCount(0);
	await page.getByRole('button', { name: 'Done drawing' }).click();
	await expect(page.getByRole('button', { name: 'Done drawing' })).toHaveCount(0);
	await expect(page.locator('.perform header')).toHaveCount(1);
});

test('a tap while a piece is still loading does not skip it', async ({ page }) => {
	await openSetList(page);
	let arrive = () => {};
	const arrived = new Promise<void>((resolve) => (arrive = resolve));
	await page.route(/\/piece\/first\/pdf\?v=/, async (route) => {
		await arrived;
		await route.fulfill({ path: `${DEMO}.pdf` });
	});
	await page.reload();
	await expect(counter(page)).toHaveText('…');
	await page.keyboard.press('PageDown');
	await showControls(page);
	await expect(heading(page)).toHaveText('First piece');
	arrive();
	await expect(counter(page)).toHaveText(/^1 \/ \d+$/);
	await page.keyboard.press('PageDown');
	await showControls(page);
	await expect(counter(page)).toHaveText(/^2 \/ \d+$/);
});

test("draws PDF pages at the screen's own resolution", async ({ page }) => {
	await openSetList(page);
	const canvas = page.locator('.piece:not(.hidden) .page canvas').first();
	await expect
		.poll(() => canvas.evaluate((el: HTMLCanvasElement) => el.width / el.getBoundingClientRect().width))
		.toBeCloseTo(2, 1);
});

test('draws on the engraved score, keeps the mark on its music, and saves it', async ({ page }) => {
	const { marks } = await openSetList(page);
	await page.getByRole('button', { name: 'Score', exact: true }).click();
	await expect(page.locator('.piece:not(.hidden) .score-markup')).toBeVisible({ timeout: 30_000 });
	await expect(counter(page)).toHaveText(/^1 \/ \d+$/, { timeout: 30_000 });

	await page.locator('.annotation-mode-toggle:visible').click();
	await page.getByRole('button', { name: 'Pen', exact: true }).click();
	await page.mouse.move(300, 300);
	await page.mouse.down();
	for (let i = 1; i <= 15; i++) await page.mouse.move(300 + i * 6, 300 + (i % 3));
	await page.mouse.up();
	await expect(shownStrokes(page)).toHaveCount(1);
	await expect.poll(() => marks.size).toBe(1);
	const [saved] = marks.values();
	expect(saved.anchor).toMatchObject({ measure: expect.any(Number), staff: expect.any(String) });

	// Engraving the score again at another size keeps the stroke.
	await page.locator('.annotation-mode-toggle:visible').click();
	const before = (await shownStrokes(page).boundingBox())!;
	await page.getByRole('button', { name: 'Zoom in' }).click();
	await expect.poll(async () => (await shownStrokes(page).boundingBox())?.width ?? 0).toBeGreaterThan(before.width);

	await page.locator('.annotation-mode-toggle:visible').click();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(shownStrokes(page)).toHaveCount(0);
	await expect.poll(() => marks.size).toBe(0);
});
