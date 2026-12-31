import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { makePdf, startFakeOmrWorker, type FakeOmrWorker } from './fakeOmrWorker';

// M1 "PDF to score", end to end against the local Backend with the OMR
// worker faked (`fakeOmrWorker.ts`), so the real job runs: paged run, part
// linking and clef snap, draft import. As an admin: "New piece from PDF" on
// the Tracks tab, "Reading page N of M" on the card, the header alert, Review
// & edit on the draft with the PDF beside it and the low-confidence systems
// (a tap selects that system's bars and turns the PDF to its page, still
// after bar inserts, undo and deletes), Discard back to the Tracks tab, then
// "Generate score from PDF" in the edit panel. And a failed job: its error,
// the alert, Try again.
//
// Needs the Backend pointed at the fake worker, which this spec starts on
// `E2E_OMR_WORKER_PORT` (see e2e/README.md):
//
//   cd Backend && docker compose -f docker-compose.yml -f docker-compose.omr-e2e.yml up -d api
//   E2E_OMR_WORKER_PORT=8790 npx playwright test omr-flow
//
// Creates its own pieces in the first group the test user administers
// (`E2E_OMR_GROUP_ID` to pick one) and deletes them afterwards. Local only.

const API_BASE = process.env.PUBLIC_API_BASE_URL ?? 'http://localhost:8000';
const BASE_URL = process.env.E2E_BASE_URL ?? 'https://localhost:5173';
const WORKER_PORT = Number(process.env.E2E_OMR_WORKER_PORT ?? 0);
const PAGES = 3;
// Long enough per page that the card's 8 s poll catches a page mid-run.
const PAGE_DELAY_MS = 4_000;
const TITLE_PREFIX = 'E2E OMR flow';

test.skip(
	/onrender\.com|maripi\.net/.test(API_BASE + BASE_URL),
	'Creates and deletes pieces: local Backend and dev server only.'
);
test.skip(
	!WORKER_PORT,
	'Set E2E_OMR_WORKER_PORT and point the Backend at the fake OMR worker (see e2e/README.md).'
);

interface LibraryEntry {
	piece_id: string;
	title: string;
	owner_id: string;
	version_id: string;
	pending_generated_version_id: string | null;
	latest_omr_job: { id: string; status: string; error_message: string | null } | null;
}

let worker: FakeOmrWorker;
let token = '';
let groupId = '';
const created = new Set<string>();

const auth = () => ({ Authorization: `Bearer ${token}` });

async function library(request: APIRequestContext): Promise<LibraryEntry[]> {
	const res = await request.get(`${API_BASE}/library/pieces`, { headers: auth() });
	expect(res.ok()).toBeTruthy();
	return (await res.json()) as LibraryEntry[];
}

async function entry(request: APIRequestContext, pieceId: string): Promise<LibraryEntry> {
	const found = (await library(request)).find((e) => e.piece_id === pieceId);
	expect(found, `piece ${pieceId} is not in the library`).toBeTruthy();
	return found!;
}

/** Deletes a piece once its job (if any) has stopped, so the job can't
 * write a draft onto a piece that is gone. */
async function deletePiece(request: APIRequestContext, pieceId: string): Promise<void> {
	await expect
		.poll(
			async () => {
				const e = (await library(request)).find((x) => x.piece_id === pieceId);
				return e?.latest_omr_job?.status ?? 'none';
			},
			{ timeout: 60_000 }
		)
		.not.toMatch(/pending|running/);
	const res = await request.delete(`${API_BASE}/library/pieces/${pieceId}`, { headers: auth() });
	expect([204, 404]).toContain(res.status());
}

/** A PDF-only piece published to the group, as "New piece from PDF" makes
 * it, without starting a job. */
async function createPdfPiece(request: APIRequestContext, title: string): Promise<string> {
	const res = await request.post(`${API_BASE}/library/pieces`, {
		headers: auth(),
		multipart: {
			title,
			owner_type: 'group',
			group_id: groupId,
			pdf_file: { name: 'scan.pdf', mimeType: 'application/pdf', buffer: makePdf(PAGES) }
		}
	});
	expect(res.status()).toBe(201);
	const { piece, version } = (await res.json()) as { piece: { id: string }; version: { id: string } };
	created.add(piece.id);
	for (const path of [
		`/library/versions/${version.id}/submit`,
		`/library/versions/${version.id}/approve`,
		`/library/pieces/${piece.id}/versions/${version.id}/distribute`
	]) {
		expect((await request.post(`${API_BASE}${path}`, { headers: auth() })).ok(), path).toBeTruthy();
	}
	return piece.id;
}

/** The group's Tracks tab, hydrated: a click before that is lost. */
async function openTracksTab(page: Page): Promise<void> {
	await page.goto(`/groups/${groupId}?tab=tracks&view=admin`);
	await page.waitForLoadState('networkidle');
}

/** The card's "Reading page N of M" line, then the draft link once the job
 * is done. A job that fails here says why (likely the Backend isn't on the
 * fake worker). */
async function expectJobRunsToDraft(page: Page, pieceId: string): Promise<void> {
	const card = page.locator(`#track-${pieceId}`);
	const reading = card.getByRole('status').filter({ hasText: new RegExp(`Reading page [1-${PAGES}] of ${PAGES}`) });
	const ready = card.getByRole('link', { name: 'Score draft ready to review' });
	const failed = card.locator('.omr-status--failed');
	const failure = async () =>
		new Error(`OMR job failed: ${await failed.innerText()}. Is the Backend running with docker-compose.omr-e2e.yml?`);
	await expect(reading.or(failed)).toBeVisible({ timeout: 20_000 });
	if (await failed.isVisible()) throw await failure();
	await expect(ready.or(failed)).toBeVisible({ timeout: 60_000 });
	if (await failed.isVisible()) throw await failure();
}

async function waitSettled(page: Page): Promise<void> {
	await page.waitForFunction(() => {
		const probe = (window as unknown as { __divisiReviewProbe?: { settled(): boolean } }).__divisiReviewProbe;
		return !!probe && probe.settled();
	});
}

/** The 1-based PDF page at the top of the scan pane: the last page whose
 * top has scrolled up to the pane's (`scrollToPage` leaves it 8 px below). */
const pdfPageAtTop = (page: Page) =>
	page.locator('.pdf-container').evaluate((el) => {
		const top = el.getBoundingClientRect().top + 16;
		const canvases = Array.from(el.querySelectorAll('.pdf-page canvas'));
		let at = 1;
		canvases.forEach((canvas, i) => {
			if (canvas.getBoundingClientRect().top <= top) at = i + 1;
		});
		return at;
	});

const probeCall = <T>(page: Page, fn: string) =>
	page.evaluate((name) => {
		const probe = (window as unknown as { __divisiReviewProbe: Record<string, () => unknown> }).__divisiReviewProbe;
		return JSON.parse(JSON.stringify(probe[name]() ?? null));
	}, fn) as Promise<T>;

test.describe('OMR: PDF to score draft', () => {
	test.describe.configure({ timeout: 240_000 });

	test.beforeAll(async ({ browser }) => {
		worker = await startFakeOmrWorker(WORKER_PORT, PAGE_DELAY_MS);
		const context = await browser.newContext({ storageState: 'e2e/.auth/state.json' });
		const cookie = (await context.cookies()).find((c) => c.name === 'divisi_session');
		await context.close();
		expect(cookie, 'no divisi_session cookie: did auth.setup run?').toBeTruthy();
		token = cookie!.value;
	});

	test.beforeEach(async ({ request }) => {
		worker.mode = 'ok';
		const groups = (await (await request.get(`${API_BASE}/groups`, { headers: auth() })).json()) as {
			id: string;
			role: string;
		}[];
		const wanted = process.env.E2E_OMR_GROUP_ID;
		const group = groups.find((g) => g.role === 'admin' && (!wanted || g.id === wanted));
		test.skip(!group, 'The test user administers no group.');
		groupId = group!.id;
		// Leftovers from an interrupted run.
		for (const e of await library(request)) {
			if (e.title.startsWith(TITLE_PREFIX)) created.add(e.piece_id);
		}
	});

	test.afterEach(async ({ request }) => {
		for (const pieceId of created) await deletePiece(request, pieceId);
		created.clear();
	});

	test.afterAll(async () => {
		await worker?.close();
	});

	test('new piece from PDF to Review & edit, discard, generate again', async ({ page, request }) => {
		const title = `${TITLE_PREFIX} ${Date.now()}`;
		const requestsBefore = worker.requests.length;
		await page.setViewportSize({ width: 1440, height: 900 });
		await openTracksTab(page);

		// Request: "New piece from PDF" creates the piece and starts the job.
		await page.getByRole('button', { name: '+ New piece from PDF' }).click();
		await page.locator('input[name="title"]').fill(title);
		await page
			.locator('input[name="pdf_file"]')
			.setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: makePdf(PAGES) });
		await page.getByRole('button', { name: 'Create and read PDF' }).click();

		await expect.poll(async () => (await library(request)).find((e) => e.title === title)?.piece_id ?? null).not.toBeNull();
		const pieceId = (await library(request)).find((e) => e.title === title)!.piece_id;
		created.add(pieceId);

		// Wait: progress on the card, then the header alert and the draft link.
		await expectJobRunsToDraft(page, pieceId);
		await expect(page.locator('.omr-alert')).toContainText(`"${title}": score ready to review`);
		expect(worker.requests.slice(requestsBefore)).toEqual(['page-01.pdf', 'page-02.pdf', 'page-03.pdf']);
		const done = await entry(request, pieceId);
		expect(done.latest_omr_job?.status).toBe('done');
		expect(done.pending_generated_version_id).not.toBeNull();

		// Review: the draft's MusicXML engraved, the scan beside it.
		await page.locator(`#track-${pieceId}`).getByRole('link', { name: 'Score draft ready to review' }).click();
		await expect(page).toHaveURL(new RegExp(`/piece/${pieceId}/review`));
		await waitSettled(page);
		await expect(page.locator('.pdf-container canvas').first()).toBeVisible({ timeout: 30_000 });

		// Each page's lone unlabelled staff is listed first; a tap opens the
		// editor in Bars mode on its bar and turns the scan to its page (each
		// fake page is three bars, the lone staff the third).
		await expect(page.getByText('Check these systems first')).toBeVisible();
		const systems = page.locator('.omr-systems button');
		const bars = () => probeCall<{ start: number; end: number } | null>(page, 'bars');
		await expect(systems).toHaveText(['System 2: bar 3', 'System 4: bar 6', 'System 6: bar 9']);
		await systems.nth(1).click();
		await expect.poll(bars).toEqual({ start: 5, end: 5 });
		await expect.poll(() => pdfPageAtTop(page)).toBe(2);
		await systems.nth(2).click();
		await expect.poll(bars).toEqual({ start: 8, end: 8 });
		await expect.poll(() => pdfPageAtTop(page)).toBe(3);
		await systems.nth(0).click();
		await expect.poll(bars).toEqual({ start: 2, end: 2 });
		await expect.poll(() => pdfPageAtTop(page)).toBe(1);
		// Part linking merged the three exported parts into Soprano and Alto,
		// and every page's bars are in.
		expect(await probeCall<number>(page, 'measureCount')).toBe(3 * PAGES);
		const staves = await probeCall<{ name: string }[]>(page, 'staves');
		expect(staves.map((s) => s.name)).toEqual(['Soprano', 'Alto']);

		// The list follows bar edits: a bar inserted before system 2 moves
		// every system on by one, undo moves them back, and a system whose
		// bars are deleted can't be tapped any more.
		await page.getByRole('button', { name: 'Insert before', exact: true }).click();
		await expect.poll(() => probeCall<number>(page, 'measureCount')).toBe(3 * PAGES + 1);
		await systems.nth(1).click();
		await expect.poll(bars).toEqual({ start: 6, end: 6 });
		await expect.poll(() => pdfPageAtTop(page)).toBe(2);
		await systems.nth(0).click();
		await expect.poll(bars).toEqual({ start: 3, end: 3 });
		await page.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
		await expect.poll(() => probeCall<number>(page, 'measureCount')).toBe(3 * PAGES);
		await systems.nth(2).click();
		await expect.poll(bars).toEqual({ start: 8, end: 8 });
		await page.locator('.delete-bars').click();
		await expect.poll(() => probeCall<number>(page, 'measureCount')).toBe(3 * PAGES - 1);
		await expect(systems.nth(2)).toBeDisabled();
		await expect(systems.nth(1)).toBeEnabled();
		await waitSettled(page);

		// Discard returns to the Tracks tab, where nothing waits any more.
		await page.getByRole('button', { name: 'Discard draft' }).click();
		await expect(page.getByText('Discard this score draft?')).toBeVisible();
		await page.getByRole('button', { name: 'Discard draft' }).last().click();
		await expect(page).toHaveURL(/tab=tracks/);
		const card = page.locator(`#track-${pieceId}`);
		await expect(card.getByRole('link', { name: 'Score draft ready to review' })).toHaveCount(0);
		expect((await entry(request, pieceId)).pending_generated_version_id).toBeNull();

		// A new job can start, from the track's edit panel this time.
		await card.getByRole('button', { name: 'Edit details' }).click();
		await card.getByRole('button', { name: 'Generate score from PDF' }).click();
		await expectJobRunsToDraft(page, pieceId);
		expect((await entry(request, pieceId)).pending_generated_version_id).not.toBeNull();
	});

	test('a failed job shows its error and Try again', async ({ page, request }) => {
		const title = `${TITLE_PREFIX} failing ${Date.now()}`;
		const pieceId = await createPdfPiece(request, title);
		worker.mode = 'fail';
		await openTracksTab(page);

		const card = page.locator(`#track-${pieceId}`);
		await card.getByRole('button', { name: 'Edit details' }).click();
		await card.getByRole('button', { name: 'Generate score from PDF' }).click();
		await expect(card.getByRole('status')).toContainText(`of ${PAGES}`, { timeout: 20_000 });

		// Every page failed, so the job did: the card says why and offers a retry.
		const failed = card.locator('.omr-status--failed');
		await expect(failed).toContainText('Score from PDF failed: paged run: every page failed', { timeout: 60_000 });
		await expect(page.locator('.omr-alert')).toContainText(`"${title}": score from PDF failed`);
		expect((await entry(request, pieceId)).latest_omr_job?.status).toBe('failed');

		// The worker recovers; Try again runs the job through to a draft.
		worker.mode = 'ok';
		await failed.getByRole('button', { name: 'Try again' }).click();
		await expect(failed).toHaveCount(0);
		await expectJobRunsToDraft(page, pieceId);
		expect((await entry(request, pieceId)).latest_omr_job?.status).toBe('done');
	});
});
