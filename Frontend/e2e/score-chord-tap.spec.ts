import { expect, test, type Page } from '@playwright/test';

// A tap between notes on the piece page sounds the chord there, in Listen
// and Step mode, and marks its column for a moment; it never moves the
// playback position or Step's cursor. A tap on a note marks no column. On
// the bundled Lacrymosa demo (SATB + piano), logged out, so no Backend is
// needed. Headless browsers play nothing: the page's `?e2e` probe lists
// what was asked to sound.
test.use({ storageState: { cookies: [], origins: [] } });

const PIECE_URL = '/piece/lacrymosa?e2e';

interface ProbeNote {
	id: string;
	staffIndex: number;
	measureIndex: number;
	onset: number | null;
	midi: number | null;
	isGrace: boolean;
}

type Rect = { x: number; y: number; width: number; height: number };

const probe = <T>(page: Page, fn: string, arg?: unknown) =>
	page.evaluate(
		([name, value]) => {
			const p = (window as unknown as { __divisiPieceProbe: Record<string, (v?: unknown) => unknown> })
				.__divisiPieceProbe;
			return JSON.parse(JSON.stringify(p[name as string](value) ?? null));
		},
		[fn, arg] as const
	) as Promise<T>;

/** A pitched note past the start with a pitched note on the staff below
 * at the same onset (a tap between their heads is in their column),
 * scrolled to sit below the header and the voice prompt. */
async function findColumn(page: Page): Promise<{ upper: ProbeNote; lower: ProbeNote; a: Rect; b: Rect }> {
	const notes = await probe<ProbeNote[]>(page, 'notes');
	const pitched = (n: ProbeNote) => !n.isGrace && n.midi !== null && !!n.onset;
	for (const upper of notes) {
		if (!pitched(upper)) continue;
		const lower = notes.find(
			(n) => pitched(n) && n.staffIndex === upper.staffIndex + 1 && n.onset === upper.onset && n.midi !== upper.midi
		);
		if (!lower) continue;
		const first = await probe<Rect | null>(page, 'noteRect', upper.id);
		if (!first) continue;
		await page.locator('.score-area').evaluate((el, by) => (el.scrollTop += by), first.y - 350);
		// Until a smooth scroll (Step mode's own, to its step) has settled.
		let a = (await probe<Rect | null>(page, 'noteRect', upper.id))!;
		for (let settled = false; !settled; ) {
			await page.waitForTimeout(250);
			const again = (await probe<Rect | null>(page, 'noteRect', upper.id))!;
			settled = again.y === a.y;
			a = again;
		}
		const b = (await probe<Rect | null>(page, 'noteRect', lower.id))!;
		return { upper, lower, a, b };
	}
	throw new Error('no column with notes on two neighbouring staves');
}

/** Taps midway between the two heads, at the upper one's centre. */
async function tapBetween(page: Page, a: Rect, b: Rect): Promise<void> {
	await page.mouse.click(a.x + a.width / 2, (a.y + a.height / 2 + b.y + b.height / 2) / 2);
}

async function expectColumnFlash(page: Page, head: Rect): Promise<void> {
	const flash = page.getByTestId('column-flash');
	await expect(flash).toHaveCount(1);
	const box = (await flash.boundingBox())!;
	expect(box.x).toBeLessThan(head.x);
	expect(box.x + box.width).toBeGreaterThan(head.x + head.width);
	expect(box.y).toBeLessThan(head.y);
	expect(box.y + box.height).toBeGreaterThan(head.y + head.height);
	await expect(flash).toHaveCount(0, { timeout: 3000 });
}

test('a tap between notes sounds the chord and marks its column, in Listen and Step mode', async ({ page }) => {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.goto(PIECE_URL);
	await expect(page.locator('[data-renderer="engine"] canvas')).toBeVisible({ timeout: 30_000 });
	await page.waitForFunction(() => {
		const p = (window as unknown as { __divisiPieceProbe?: { notes(): unknown[] } }).__divisiPieceProbe;
		return !!p && p.notes().length > 0;
	});

	// Listen mode, stopped.
	const { upper, lower, a, b } = await findColumn(page);
	const chords = () => probe<number[][]>(page, 'chordTaps');
	const position = await probe<number>(page, 'positionMs');
	const count = (await chords()).length;
	await tapBetween(page, a, b);
	expect((await chords()).length).toBe(count + 1);
	expect((await chords()).at(-1)).toEqual(expect.arrayContaining([upper.midi, lower.midi]));
	expect(await probe<number>(page, 'positionMs')).toBe(position);
	await expectColumnFlash(page, a);

	// A note tap seeks there and marks no column.
	await page.mouse.click(a.x + a.width / 2, a.y + a.height / 2);
	await expect(page.getByTestId('column-flash')).toHaveCount(0);
	expect((await chords()).length).toBe(count + 1);
	await expect.poll(() => probe<number>(page, 'positionMs')).toBeGreaterThan(position);

	// Step mode: the same, and the practice cursor stays on its step.
	const modes = page.getByRole('group', { name: 'Practice mode' });
	await modes.getByRole('button', { name: 'Step' }).click();
	await expect(modes.getByRole('button', { name: 'Step' })).toHaveAttribute('aria-pressed', 'true');
	const step = await probe<number>(page, 'stepIndex');
	const inStep = await findColumn(page);
	const before = (await chords()).length;
	await tapBetween(page, inStep.a, inStep.b);
	expect((await chords()).length).toBe(before + 1);
	expect((await chords()).at(-1)).toEqual(expect.arrayContaining([inStep.upper.midi, inStep.lower.midi]));
	expect(await probe<number>(page, 'stepIndex')).toBe(step);
	await expectColumnFlash(page, inStep.a);
});
