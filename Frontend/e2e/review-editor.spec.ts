import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

// The review page's note editor, end to end against a local Backend: tap a
// note on the engraved score (the tap must select exactly that note: a past
// renderer picked the one before it), transpose it, undo, redo, save the
// working draft, reload and find the edit in the draft, then Discard it.
// The same round trip for the clef tool (over bars picked on the score, then
// the whole part) and the key tool. Bars mode: select bars on the score,
// insert and delete, undo, and leave with nothing saved. Audition: what the
// editor asks to sound for a tap, a step and a pitch change, and for a tap
// before edit mode (the probe's list, since a headless browser plays
// nothing).
//
// Needs a piece the test user administers, with a music file and a PDF and
// no pending draft (so Discard can only ever drop the draft this test made).
// `E2E_REVIEW_PIECE_ID` picks one; otherwise the first such piece is used.
// Local only: it writes a draft and then discards it.
//
//   E2E_BASE_URL=https://localhost:5174 npx playwright test review-editor
//
// `E2E_SHOTS_DIR` also saves desktop and phone screenshots of the toolbar
// and of the clef tool with a range picked.

const API_BASE = process.env.PUBLIC_API_BASE_URL ?? 'http://localhost:8000';
const BASE_URL = process.env.E2E_BASE_URL ?? 'https://localhost:5173';
const SHOTS_DIR = process.env.E2E_SHOTS_DIR;

interface ProbeNote {
	index: number;
	partId: string;
	measureIndex: number;
	isRest: boolean;
	isChord: boolean;
	isGrace: boolean;
	pitch: { step: string; alter: number; octave: number } | null;
}

const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const midi = (pitch: ProbeNote['pitch']) => (pitch ? 12 * (pitch.octave + 1) + STEP[pitch.step] + pitch.alter : null);

test.skip(
	/onrender\.com|maripi\.net/.test(API_BASE + BASE_URL),
	'Writes and discards a draft: local Backend and dev server only.'
);

async function authToken(page: Page): Promise<string> {
	const cookie = (await page.context().cookies()).find((c) => c.name === 'divisi_session');
	expect(cookie, 'no divisi_session cookie: did auth.setup run?').toBeTruthy();
	return cookie!.value;
}

/** A piece the user administers, with both files and no pending draft. */
async function findPiece(request: APIRequestContext, token: string): Promise<string | null> {
	const headers = { Authorization: `Bearer ${token}` };
	const pieces = (await (await request.get(`${API_BASE}/library/pieces`, { headers })).json()) as {
		piece_id: string;
		owner_type: string;
		owner_id: string;
		has_music: boolean;
		has_pdf: boolean;
		pending_generated_version_id: string | null;
	}[];
	const groups = (await (await request.get(`${API_BASE}/groups`, { headers })).json()) as { id: string; role: string }[];
	const adminOf = new Set(groups.filter((g) => g.role === 'admin').map((g) => g.id));
	const wanted = process.env.E2E_REVIEW_PIECE_ID;
	const piece = pieces.find(
		(p) =>
			(!wanted || p.piece_id === wanted) &&
			p.owner_type === 'group' &&
			adminOf.has(p.owner_id) &&
			p.has_music &&
			p.has_pdf &&
			!p.pending_generated_version_id
	);
	return piece?.piece_id ?? null;
}

async function pendingDraft(request: APIRequestContext, token: string, pieceId: string): Promise<string | null> {
	const pieces = (await (
		await request.get(`${API_BASE}/library/pieces`, { headers: { Authorization: `Bearer ${token}` } })
	).json()) as { piece_id: string; pending_generated_version_id: string | null }[];
	return pieces.find((p) => p.piece_id === pieceId)?.pending_generated_version_id ?? null;
}

async function waitSettled(page: Page): Promise<void> {
	await page.waitForFunction(() => {
		const probe = (window as unknown as { __divisiReviewProbe?: { settled(): boolean } }).__divisiReviewProbe;
		return !!probe && probe.settled();
	});
}

async function enterEditMode(page: Page): Promise<void> {
	const toggle = page.getByRole('button', { name: 'Edit notes' });
	// A save or Discard reloads the data, not the page: edit mode stays on.
	if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
	await expect(toggle).toHaveAttribute('aria-pressed', 'true');
	// The model pairs with the drawn notes once built.
	await page.waitForFunction(() => {
		const probe = (window as unknown as { __divisiReviewProbe?: { noteRect(i: number): unknown; notes(): unknown[] } })
			.__divisiReviewProbe;
		return !!probe && probe.notes().length > 0 && probe.noteRect(0) !== null;
	});
}

const probeCall = <T>(page: Page, fn: string, arg?: unknown) =>
	page.evaluate(
		([name, value]) => {
			const probe = (window as unknown as { __divisiReviewProbe: Record<string, (v?: unknown) => unknown> })
				.__divisiReviewProbe;
			return JSON.parse(JSON.stringify(probe[name as string](value) ?? null));
		},
		[fn, arg] as const
	) as Promise<T>;

/** Scrolls the score pane so note `index` sits near the top of it (on a
 * phone with the clef tool open the pane is short). */
async function scrollToNote(page: Page, index: number): Promise<void> {
	const rect = await probeCall<{ y: number } | null>(page, 'noteRect', index);
	expect(rect, `note ${index} is not laid out`).not.toBeNull();
	const box = (await page.locator('.pane-score-scroll').boundingBox())!;
	await page.locator('.pane-score-scroll').evaluate((el, by) => (el.scrollTop += by), rect!.y - box.y - 30);
}

/** Taps the centre of note `index`'s head and returns what got selected. */
async function tapNote(page: Page, index: number): Promise<ProbeNote | null> {
	const rect = await probeCall<{ x: number; y: number; width: number; height: number } | null>(page, 'noteRect', index);
	expect(rect, `note ${index} is not laid out`).not.toBeNull();
	await page.mouse.click(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
	return probeCall<ProbeNote | null>(page, 'selected');
}

/** A column tap's flash is up, straddling `head` horizontally and taller
 * than it (it spans the system), and goes again by itself. */
async function expectColumnFlash(page: Page, head: { x: number; y: number; width: number; height: number }): Promise<void> {
	const flash = page.getByTestId('column-flash');
	await expect(flash).toHaveCount(1);
	const box = (await flash.boundingBox())!;
	expect(box.x).toBeLessThan(head.x);
	expect(box.x + box.width).toBeGreaterThan(head.x + head.width);
	expect(box.y).toBeLessThan(head.y);
	expect(box.y + box.height).toBeGreaterThan(head.y + head.height);
	await expect(flash).toHaveCount(0, { timeout: 3000 });
}

/** Scrolls the score pane so the first pitched note sits near its top
 * (on a phone the opening bars can be all rests). */
async function scrollToFirstPitched(page: Page): Promise<void> {
	const notes = await probeCall<ProbeNote[]>(page, 'notes');
	const first = notes.find((n) => !n.isRest && !n.isGrace && !n.isChord && n.pitch);
	expect(first).toBeDefined();
	const rect = await probeCall<{ y: number } | null>(page, 'noteRect', first!.index);
	const box = (await page.locator('.pane-score-scroll').boundingBox())!;
	await page.locator('.pane-score-scroll').evaluate((el, by) => (el.scrollTop += by), rect!.y - box.y - 60);
}

/** Pitched, single (not chord member or grace) notes on screen, in score
 * order, so neighbours in one voice come up: exactly the pair a tap used
 * to confuse. Clear of the floating zoom pill and AI-edit button. */
async function visibleTargets(page: Page, limit = 8): Promise<number[]> {
	const notes = await probeCall<ProbeNote[]>(page, 'notes');
	const box = (await page.locator('.pane-score-scroll').boundingBox())!;
	const picked: number[] = [];
	for (const note of notes) {
		if (note.isRest || note.isChord || note.isGrace || !note.pitch) continue;
		const rect = await probeCall<{ x: number; y: number } | null>(page, 'noteRect', note.index);
		if (!rect || rect.x < box.x || rect.x > box.x + box.width - 40) continue;
		if (rect.y < box.y || rect.y > box.y + box.height - 70) continue;
		picked.push(note.index);
		if (picked.length >= limit) break;
	}
	return picked;
}

test.describe('review page note editor', () => {
	test.beforeEach(({ page }) => {
		// The unsaved-edits guard's confirm(): accept, never hang.
		page.on('dialog', (dialog) => void dialog.accept());
	});

	test('tap, transpose, undo, redo, save, reload, discard', async ({ page, request }) => {
		const token = await authToken(page);
		const pieceId = await findPiece(request, token);
		test.skip(!pieceId, 'No piece with music + PDF and no pending draft for the test user.');

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/piece/${pieceId}/review?e2e`);
		await waitSettled(page);
		await enterEditMode(page);

		// Taps land on the tapped head, on every part's staff.
		const targets = await visibleTargets(page);
		expect(targets.length).toBeGreaterThan(1);
		for (const index of targets) {
			const selected = await tapNote(page, index);
			expect(selected?.index, `tap on note ${index}`).toBe(index);
		}

		const target = targets[0];
		await tapNote(page, target);
		const before = midi((await probeCall<ProbeNote>(page, 'selected')).pitch)!;
		const draftBefore = await pendingDraft(request, token, pieceId!);
		let draftId: string | null = null;

		try {
			await page.getByRole('button', { name: /^Up a semitone/ }).click();
			expect(midi((await probeCall<ProbeNote>(page, 'selected')).pitch)).toBe(before + 1);
			await expect(page.getByText('Unsaved changes')).toBeVisible();

			await page.getByRole('button', { name: /^Undo/ }).click();
			expect(midi((await probeCall<ProbeNote>(page, 'selected')).pitch)).toBe(before);
			await expect(page.getByText('Unsaved changes')).toBeHidden();

			await page.getByRole('button', { name: /^Redo/ }).click();
			expect(midi((await probeCall<ProbeNote>(page, 'selected')).pitch)).toBe(before + 1);

			// The keyboard path too: up, then down again.
			await page.keyboard.press('ArrowUp');
			expect(midi((await probeCall<ProbeNote>(page, 'selected')).pitch)).toBe(before + 2);
			await page.keyboard.press('ArrowDown');
			expect(midi((await probeCall<ProbeNote>(page, 'selected')).pitch)).toBe(before + 1);

			await waitSettled(page);
			// Still painted on the redrawn score, and still the same note.
			expect(await probeCall(page, 'noteRect', target)).not.toBeNull();
			if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/review-editor-DL.png` });

			await page.getByRole('button', { name: 'Save draft' }).click();
			// Saved: the page comes back showing the draft's Approve/Discard bar.
			await expect(page.getByRole('button', { name: 'Approve and publish' })).toBeVisible({ timeout: 30_000 });
			await expect(page.getByText('Unsaved changes')).toBeHidden();
			draftId = await pendingDraft(request, token, pieceId!);
			expect(draftId).not.toBeNull();
			expect(draftBefore).toBeNull();

			// A fresh load reads the draft's stored file.
			await page.reload();
			await waitSettled(page);
			await enterEditMode(page);
			const saved = (await probeCall<ProbeNote[]>(page, 'notes'))[target];
			expect(midi(saved.pitch)).toBe(before + 1);

			// Discard drops the draft; the live version comes back unedited.
			await page.getByRole('button', { name: 'Discard draft' }).click();
			await page.getByRole('button', { name: 'Discard draft' }).last().click();
			await expect(page.getByRole('button', { name: 'Approve and publish' })).toBeHidden({ timeout: 30_000 });
			expect(await pendingDraft(request, token, pieceId!)).toBeNull();
			draftId = null;
			await waitSettled(page);
			await enterEditMode(page);
			expect(midi((await probeCall<ProbeNote[]>(page, 'notes'))[target].pitch)).toBe(before);
		} finally {
			// A failure past the save must not leave the draft behind.
			const leftover = draftId ?? (draftBefore ? null : await pendingDraft(request, token, pieceId!));
			if (leftover) {
				await request.post(`${API_BASE}/library/versions/${leftover}/reject`, {
					headers: { Authorization: `Bearer ${token}` }
				});
			}
		}
	});

	test('clef over picked bars and the whole part, key, undo, redo, save, reload, discard', async ({
		page,
		request
	}) => {
		const token = await authToken(page);
		const pieceId = await findPiece(request, token);
		test.skip(!pieceId, 'No piece with music + PDF and no pending draft for the test user.');

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/piece/${pieceId}/review?e2e`);
		await waitSettled(page);
		await enterEditMode(page);

		// The tenor staff (the Lacrimosa demo's reads in treble 8vb); any part
		// with four or more bars of notes would do.
		const staves = await probeCall<{ partId: string; staff: number; name: string }[]>(page, 'staves');
		const tenor = staves.find((s) => /tenor/i.test(s.name)) ?? staves[0];
		const notes = await probeCall<ProbeNote[]>(page, 'notes');
		const pitched = (n: ProbeNote) => n.partId === tenor.partId && !n.isRest && !n.isGrace && !n.isChord && !!n.pitch;
		const firstBar = notes.find(pitched)!.measureIndex;
		const inBar = (bar: number) => notes.find((n) => n.partId === tenor.partId && n.measureIndex === bar && !n.isGrace)!;
		const target = notes.find(pitched)!;
		const [barA, barB] = [firstBar + 1, firstBar + 2];
		const bars = (await probeCall<unknown[]>(page, 'clefs', tenor)).length;
		expect(bars).toBeGreaterThan(barB + 1);
		const pitchesBefore = notes.map((n) => midi(n.pitch));
		const clefsBefore = await probeCall<{ sign: string; line: number }[]>(page, 'clefs', tenor);
		const keyBefore = await probeCall<number | null>(page, 'keyAt', target.index);
		const draftBefore = await pendingDraft(request, token, pieceId!);
		let draftId: string | null = null;
		const allPitches = async () => (await probeCall<ProbeNote[]>(page, 'notes')).map((n) => midi(n.pitch));
		const clefs = () => probeCall<{ sign: string; line: number; octaveChange?: number }[]>(page, 'clefs', tenor);

		try {
			await scrollToNote(page, target.index);
			expect((await tapNote(page, target.index))?.index).toBe(target.index);
			await page.getByRole('button', { name: 'Staff', exact: true }).click();
			const tools = page.getByRole('group', { name: /^Clef for / });
			await expect(tools).toBeVisible();

			// Bass over two bars picked on the score: the taps name bars and
			// leave the selected note alone.
			await tools.getByRole('button', { name: 'Bass clef' }).click();
			await tools.getByRole('button', { name: 'Pick on score' }).click();
			await expect(page.getByText('Tap the first bar on the score.')).toBeVisible();
			await scrollToNote(page, inBar(barA).index);
			await tapNote(page, inBar(barA).index);
			await expect(page.getByText('Now tap the last bar.')).toBeVisible();
			await scrollToNote(page, inBar(barB).index);
			const stillSelected = await tapNote(page, inBar(barB).index);
			expect(stillSelected?.index).toBe(target.index);
			await expect(tools.getByLabel('From bar')).toHaveValue(String(barA + 1));
			await expect(tools.getByLabel('To bar')).toHaveValue(String(barB + 1));
			if (SHOTS_DIR) {
				await scrollToNote(page, target.index);
				await page.screenshot({ path: `${SHOTS_DIR}/review-clef-DL.png` });
			}

			await tools.getByRole('button', { name: 'Apply', exact: true }).click();
			let after = await clefs();
			expect(after[barA]).toEqual({ sign: 'F', line: 4 });
			expect(after[barB]).toEqual({ sign: 'F', line: 4 });
			expect(after[barA - 1]).toEqual(clefsBefore[barA - 1]);
			expect(after[barB + 1]).toEqual(clefsBefore[barB + 1]);
			expect(await allPitches()).toEqual(pitchesBefore);

			// Alto for the whole part in one tap.
			await tools.getByRole('button', { name: /^Alto clef/ }).click();
			await tools.getByRole('button', { name: 'Whole part' }).click();
			after = await clefs();
			expect(after.every((c) => c?.sign === 'C' && c.line === 3)).toBe(true);
			expect(await allPitches()).toEqual(pitchesBefore);

			// Two sharps from the selected note's bar, every part.
			await page.getByRole('button', { name: 'Key', exact: true }).click();
			await page.getByLabel('Key signature').selectOption({ label: '2 sharps (D major / B minor)' });
			await page.getByRole('button', { name: 'Apply', exact: true }).click();
			expect(await probeCall<number>(page, 'keyAt', target.index)).toBe(2);
			const otherPart = notes.find((n) => n.partId !== tenor.partId && n.measureIndex === target.measureIndex);
			if (otherPart) expect(await probeCall<number>(page, 'keyAt', otherPart.index)).toBe(2);
			expect(await allPitches()).toEqual(pitchesBefore);

			// Undo walks back key, whole part, range; redo comes forward again.
			const undo = page.getByRole('button', { name: /^Undo/ });
			const redo = page.getByRole('button', { name: /^Redo/ });
			await undo.click();
			expect(await probeCall<number | null>(page, 'keyAt', target.index)).toBe(keyBefore);
			await undo.click();
			expect((await clefs())[barA]).toEqual({ sign: 'F', line: 4 });
			expect((await clefs())[barB + 1]).toEqual(clefsBefore[barB + 1]);
			await undo.click();
			expect(await clefs()).toEqual(clefsBefore);
			await expect(page.getByText('Unsaved changes')).toBeHidden();
			await redo.click();
			await redo.click();
			await redo.click();
			expect((await clefs()).every((c) => c?.sign === 'C' && c.line === 3)).toBe(true);
			expect(await probeCall<number>(page, 'keyAt', target.index)).toBe(2);

			await waitSettled(page);
			await page.getByRole('button', { name: 'Save draft' }).click();
			await expect(page.getByRole('button', { name: 'Approve and publish' })).toBeVisible({ timeout: 30_000 });
			draftId = await pendingDraft(request, token, pieceId!);
			expect(draftId).not.toBeNull();
			expect(draftBefore).toBeNull();

			await page.reload();
			await waitSettled(page);
			await enterEditMode(page);
			expect((await clefs()).every((c) => c?.sign === 'C' && c.line === 3)).toBe(true);
			expect(await probeCall<number>(page, 'keyAt', target.index)).toBe(2);
			expect(await allPitches()).toEqual(pitchesBefore);

			await page.getByRole('button', { name: 'Discard draft' }).click();
			await page.getByRole('button', { name: 'Discard draft' }).last().click();
			await expect(page.getByRole('button', { name: 'Approve and publish' })).toBeHidden({ timeout: 30_000 });
			expect(await pendingDraft(request, token, pieceId!)).toBeNull();
			draftId = null;
			await waitSettled(page);
			await enterEditMode(page);
			expect(await clefs()).toEqual(clefsBefore);
		} finally {
			const leftover = draftId ?? (draftBefore ? null : await pendingDraft(request, token, pieceId!));
			if (leftover) {
				await request.post(`${API_BASE}/library/versions/${leftover}/reject`, {
					headers: { Authorization: `Bearer ${token}` }
				});
			}
		}
	});

	test('bars: select, insert after, undo, delete a range, undo, keyboard', async ({ page, request }) => {
		const token = await authToken(page);
		const pieceId = await findPiece(request, token);
		test.skip(!pieceId, 'No piece with music + PDF and no pending draft for the test user.');

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/piece/${pieceId}/review?e2e`);
		await waitSettled(page);
		await enterEditMode(page);
		const draftBefore = await pendingDraft(request, token, pieceId!);

		await page.getByRole('button', { name: 'Bars', exact: true }).click();
		await expect(page.getByRole('toolbar', { name: 'Bar tools' })).toBeVisible();
		const count = await probeCall<number>(page, 'measureCount');
		const bars = () => probeCall<{ start: number; end: number } | null>(page, 'bars');
		const measureCount = () => probeCall<number>(page, 'measureCount');

		// A note in one bar and one in the next bar of the same part.
		const notes = await probeCall<ProbeNote[]>(page, 'notes');
		const single = (n: ProbeNote) => !n.isRest && !n.isGrace && !n.isChord && !!n.pitch;
		const nextOf = (a: ProbeNote) =>
			notes.find((b) => single(b) && b.partId === a.partId && b.measureIndex === a.measureIndex + 1);
		const first = notes.find((a) => single(a) && nextOf(a))!;
		expect(first, 'no two neighbouring bars with notes').toBeDefined();
		const second = nextOf(first)!;
		const tapBar = async (note: ProbeNote) => {
			await scrollToNote(page, note.index);
			await tapNote(page, note.index);
		};
		const bar = first.measureIndex;

		// A tap on a note selects its bar, not the note, and bands it.
		await tapBar(first);
		expect(await bars()).toEqual({ start: bar, end: bar });
		expect(await probeCall(page, 'selected')).toBeNull();
		await expect(page.locator('.bar-band').first()).toBeVisible();
		await expect(page.getByText(/^Bar \d+$/)).toBeVisible();

		// Insert one bar after it: selected, one more bar, unsaved.
		await page.getByRole('button', { name: 'Insert after', exact: true }).click();
		expect(await measureCount()).toBe(count + 1);
		expect(await bars()).toEqual({ start: bar + 1, end: bar + 1 });
		await expect(page.getByText('Unsaved changes')).toBeVisible();
		await page.getByRole('button', { name: /^Undo/ }).click();
		expect(await measureCount()).toBe(count);
		await expect(page.getByText('Unsaved changes')).toBeHidden();

		// A second tap makes a range; Delete takes both bars out.
		await waitSettled(page);
		await page.keyboard.press('Escape');
		expect(await bars()).toBeNull();
		await tapBar(first);
		await tapBar(second);
		expect(await bars()).toEqual({ start: bar, end: bar + 1 });
		await expect(page.getByText(/^Bars \d+ to \d+$/)).toBeVisible();
		await page.getByRole('button', { name: 'Delete', exact: true }).click();
		expect(await measureCount()).toBe(count - 2);
		expect(await bars()).toEqual({ start: bar, end: bar });
		await page.getByRole('button', { name: /^Undo/ }).click();
		expect(await measureCount()).toBe(count);

		// The keys: Right moves, Shift+Right stretches, Backspace deletes,
		// Ctrl+Z puts it back.
		await page.keyboard.press('ArrowRight');
		expect(await bars()).toEqual({ start: bar + 1, end: bar + 1 });
		await page.keyboard.press('Shift+ArrowRight');
		expect(await bars()).toEqual({ start: bar + 1, end: bar + 2 });
		await page.keyboard.press('Backspace');
		expect(await measureCount()).toBe(count - 2);
		await page.keyboard.press('ControlOrMeta+z');
		expect(await measureCount()).toBe(count);
		await expect(page.getByText('Unsaved changes')).toBeHidden();
		if (SHOTS_DIR) {
			await waitSettled(page);
			await page.screenshot({ path: `${SHOTS_DIR}/review-bars-DL.png` });
		}

		// Back to Notes: the bar selection goes, a tap selects a note again.
		await page.getByRole('button', { name: 'Notes', exact: true }).click();
		expect(await bars()).toBeNull();
		await waitSettled(page);
		await scrollToNote(page, first.index);
		expect((await tapNote(page, first.index))?.index).toBe(first.index);
		// Nothing was saved.
		expect(await pendingDraft(request, token, pieceId!)).toBe(draftBefore);
	});

	test('audition: a selected or changed note sounds, a tap between notes sounds the chord', async ({
		page,
		request
	}) => {
		const token = await authToken(page);
		const pieceId = await findPiece(request, token);
		test.skip(!pieceId, 'No piece with music + PDF and no pending draft for the test user.');

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/piece/${pieceId}/review?e2e`);
		await waitSettled(page);
		await enterEditMode(page);
		const draftBefore = await pendingDraft(request, token, pieceId!);
		// Headless Chromium plays nothing: the probe lists what was asked for.
		const auditions = () => probeCall<number[][]>(page, 'auditions');
		const last = async () => (await auditions()).at(-1) ?? null;

		// A note in a bar where another part has a note too, so a tap in the
		// gap between their staves is in the same column.
		const notes = await probeCall<ProbeNote[]>(page, 'notes');
		const single = (n: ProbeNote) => !n.isRest && !n.isGrace && !n.isChord && !!n.pitch;
		const partner = (a: ProbeNote) =>
			notes.find((b) => single(b) && b.partId !== a.partId && b.measureIndex === a.measureIndex);
		const target = notes.find((a) => single(a) && partner(a))!;
		expect(target, 'no bar with notes in two parts').toBeDefined();
		const pitch = midi(target.pitch)!;

		// A tap selects and sounds the note, and marks no column.
		const flash = page.getByTestId('column-flash');
		await scrollToNote(page, target.index);
		expect((await tapNote(page, target.index))?.index).toBe(target.index);
		expect(await last()).toEqual([pitch]);
		await expect(flash).toHaveCount(0);

		// A pitch change sounds the new pitch; undo stays silent.
		await page.keyboard.press('ArrowUp');
		expect(await last()).toEqual([pitch + 1]);
		const heard = (await auditions()).length;
		await page.keyboard.press('ControlOrMeta+z');
		expect((await auditions()).length).toBe(heard);
		await expect(page.getByText('Unsaved changes')).toBeHidden();
		await waitSettled(page);

		// Stepping to the next note sounds it (unless it is a rest).
		await page.keyboard.press('ArrowRight');
		const stepped = await probeCall<ProbeNote | null>(page, 'selected');
		if (stepped?.pitch && !stepped.isRest) expect(await last()).toEqual([midi(stepped.pitch)]);
		await page.keyboard.press('ArrowLeft');
		expect(await last()).toEqual([pitch]);

		// A tap between the two parts' staves, in the target's column: the
		// chord sounding there, the target's pitch in it; the selection stays.
		const a = (await probeCall<{ x: number; y: number; width: number; height: number }>(page, 'noteRect', target.index))!;
		const b = (await probeCall<{ y: number; height: number }>(page, 'noteRect', partner(target)!.index))!;
		const count = (await auditions()).length;
		await page.mouse.click(a.x + a.width / 2, (a.y + a.height / 2 + b.y + b.height / 2) / 2);
		expect((await auditions()).length).toBe(count + 1);
		expect(await last()).toContain(pitch);
		expect((await probeCall<ProbeNote | null>(page, 'selected'))?.index).toBe(target.index);
		// The column flashes, over the target's head, then fades away.
		await expectColumnFlash(page, a);

		// Bars mode taps select bars and sound nothing.
		await page.getByRole('button', { name: 'Bars', exact: true }).click();
		await tapNote(page, target.index);
		expect(await probeCall(page, 'bars')).toEqual({ start: target.measureIndex, end: target.measureIndex });
		expect((await auditions()).length).toBe(count + 1);

		expect(await pendingDraft(request, token, pieceId!)).toBe(draftBefore);
	});

	test('audition before edit mode: a tap on a note sounds it, a tap between notes sounds the chord', async ({
		page,
		request
	}) => {
		const token = await authToken(page);
		const pieceId = await findPiece(request, token);
		test.skip(!pieceId, 'No piece with music + PDF and no pending draft for the test user.');

		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(`/piece/${pieceId}/review?e2e`);
		await waitSettled(page);
		// Edit mode builds the model the probe finds notes with; it stays
		// built after leaving.
		await enterEditMode(page);
		const notes = await probeCall<ProbeNote[]>(page, 'notes');
		const single = (n: ProbeNote) => !n.isRest && !n.isGrace && !n.isChord && !!n.pitch;
		const partner = (a: ProbeNote) =>
			notes.find((b) => single(b) && b.partId !== a.partId && b.measureIndex === a.measureIndex);
		const target = notes.find((a) => single(a) && partner(a))!;
		expect(target, 'no bar with notes in two parts').toBeDefined();
		const pitch = midi(target.pitch)!;
		const toggle = page.getByRole('button', { name: 'Edit notes' });
		await toggle.click();
		await expect(toggle).toHaveAttribute('aria-pressed', 'false');
		await waitSettled(page);

		const auditions = () => probeCall<number[][]>(page, 'auditions');
		await scrollToNote(page, target.index);
		const count = (await auditions()).length;
		// A tap on the note sounds it, selects nothing and marks no column.
		expect(await tapNote(page, target.index)).toBeNull();
		expect((await auditions()).length).toBe(count + 1);
		expect((await auditions()).at(-1)).toEqual([pitch]);
		await expect(page.getByTestId('column-flash')).toHaveCount(0);

		// A tap between the two parts' staves, in the target's column.
		const a = (await probeCall<{ x: number; y: number; width: number; height: number }>(page, 'noteRect', target.index))!;
		const b = (await probeCall<{ y: number; height: number }>(page, 'noteRect', partner(target)!.index))!;
		await page.mouse.click(a.x + a.width / 2, (a.y + a.height / 2 + b.y + b.height / 2) / 2);
		expect((await auditions()).length).toBe(count + 2);
		expect((await auditions()).at(-1)).toContain(pitch);
		await expectColumnFlash(page, a);
	});

	test('bars at phone width: the bar tools fit', async ({ page, request }) => {
		const token = await authToken(page);
		const pieceId = await findPiece(request, token);
		test.skip(!pieceId, 'No piece with music + PDF and no pending draft for the test user.');

		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/piece/${pieceId}/review?e2e`);
		await waitSettled(page);
		await enterEditMode(page);
		await page.getByRole('button', { name: 'Bars', exact: true }).click();
		await scrollToFirstPitched(page);
		const [target] = await visibleTargets(page);
		expect(target).toBeDefined();
		await tapNote(page, target);
		await expect(page.getByRole('button', { name: 'Insert after', exact: true })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
		expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
		if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/review-bars-PL.png` });
	});

	test('phone width: the toolbar fits and a tap selects', async ({ page, request }) => {
		const token = await authToken(page);
		const pieceId = await findPiece(request, token);
		test.skip(!pieceId, 'No piece with music + PDF and no pending draft for the test user.');

		await page.setViewportSize({ width: 390, height: 844 });
		await page.goto(`/piece/${pieceId}/review?e2e`);
		await waitSettled(page);
		await enterEditMode(page);
		await scrollToFirstPitched(page);
		const [target] = await visibleTargets(page);
		expect(target).toBeDefined();
		expect((await tapNote(page, target))?.index).toBe(target);
		await expect(page.getByRole('toolbar', { name: 'Note tools' })).toBeVisible();
		// No sideways page scroll at phone width.
		const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
		expect(overflow).toBeLessThanOrEqual(0);
		if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/review-editor-PL.png` });

		// The clef tool fits too, with a range picked on the score.
		await page.getByRole('button', { name: 'Staff', exact: true }).click();
		const tools = page.getByRole('group', { name: /^Clef for / });
		await expect(tools).toBeVisible();
		await tools.getByRole('button', { name: 'Pick on score' }).click();
		const notes = await probeCall<ProbeNote[]>(page, 'notes');
		const selected = (await probeCall<ProbeNote>(page, 'selected'))!;
		const sameStaff = notes.filter((n) => n.partId === selected.partId && !n.isGrace);
		const next = sameStaff.find((n) => n.measureIndex === selected.measureIndex + 1)!;
		await scrollToNote(page, selected.index);
		await tapNote(page, selected.index);
		await scrollToNote(page, next.index);
		await tapNote(page, next.index);
		await expect(tools.getByLabel('To bar')).toHaveValue(String(next.measureIndex + 1));
		await scrollToNote(page, selected.index);
		expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
		if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/review-clef-PL.png` });
	});
});
