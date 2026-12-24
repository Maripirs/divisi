import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

// The review page's note editor, end to end against a local Backend: tap a
// note on the engraved score (the tap must select exactly that note: a past
// renderer picked the one before it), transpose it, undo, redo, save the
// working draft, reload and find the edit in the draft, then Discard it.
//
// Needs a piece the test user administers, with a music file and a PDF and
// no pending draft (so Discard can only ever drop the draft this test made).
// `E2E_REVIEW_PIECE_ID` picks one; otherwise the first such piece is used.
// Local only: it writes a draft and then discards it.
//
//   E2E_BASE_URL=https://localhost:5174 npx playwright test review-editor
//
// `E2E_SHOTS_DIR` also saves desktop and phone screenshots of the toolbar.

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

const probeCall = <T>(page: Page, fn: string, arg?: number) =>
	page.evaluate(
		([name, value]) => {
			const probe = (window as unknown as { __divisiReviewProbe: Record<string, (v?: number) => unknown> })
				.__divisiReviewProbe;
			return JSON.parse(JSON.stringify(probe[name as string](value as number | undefined) ?? null));
		},
		[fn, arg] as const
	) as Promise<T>;

/** Taps the centre of note `index`'s head and returns what got selected. */
async function tapNote(page: Page, index: number): Promise<ProbeNote | null> {
	const rect = await probeCall<{ x: number; y: number; width: number; height: number } | null>(page, 'noteRect', index);
	expect(rect, `note ${index} is not laid out`).not.toBeNull();
	await page.mouse.click(rect!.x + rect!.width / 2, rect!.y + rect!.height / 2);
	return probeCall<ProbeNote | null>(page, 'selected');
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
	});
});
