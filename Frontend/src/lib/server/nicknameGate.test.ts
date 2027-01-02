import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Cookies } from '@sveltejs/kit';

vi.mock('$env/static/public', () => ({ PUBLIC_API_BASE_URL: 'https://api.test' }));
// Locale-free links: these tests are about where the gate sends people,
// not the `/es` prefix.
vi.mock('$lib/i18n', () => ({ lh: (path: string) => path }));

const { loadNicknameGate, unlockNicknameGate } = await import('./nicknameGate');
const { resolveCleanPath, resumeGuestPieceAccess } = await import('./cleanUrls');

const API = 'https://api.test';
const JOIN_CODE = 'ABCD2345';

interface Group {
	nickname: string;
	name: string;
	id: string;
	password: string | null;
	members: string[];
	pieces: Record<string, string>;
	guestPieces: Record<string, string>;
	pages: string[];
	guestPages: string[];
}

const sfcc: Group = {
	nickname: 'sfcc',
	name: 'San Francisco City Chorus',
	id: 'group-1',
	password: 's3cret',
	members: ['member-token'],
	pieces: { 'der-abend': 'piece-1', 'old-song': 'piece-archived' },
	guestPieces: { 'der-abend': 'piece-1' },
	pages: ['picnic', 'private'],
	guestPages: ['picnic']
};

/** A stand-in for the Backend's `/nicknames/...` routes, with the same
 * access rules, recording every call so tests can assert what was (and
 * wasn't) asked. */
function fakeBackend(group: Group) {
	const calls: string[] = [];
	const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		const method = init?.method ?? 'GET';
		calls.push(`${method} ${url.replace(API, '')}`);
		const auth = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? null;
		const body = init?.body ? JSON.parse(String(init.body)) : {};
		const match = url.match(/^https:\/\/api\.test\/nicknames\/([^/]+)\/(.+)$/);
		const respond = (status: number, payload: unknown = { detail: 'x' }) =>
			new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
		if (!match || match[1] !== group.nickname) return respond(404);
		const [, , rest] = match;
		const pieceFor = (slug: string | null | undefined) => (slug ? (group.guestPieces[slug] ?? null) : null);
		const pageFor = (slug: string | null | undefined) => (slug && group.guestPages.includes(slug) ? slug : null);
		if (rest === 'public') {
			return respond(200, { group_name: group.name, nickname: group.nickname, guest_password_required: group.password !== null });
		}
		if (rest === 'membership') {
			return auth && group.members.includes(auth) ? respond(200, { group_id: group.id }) : respond(404);
		}
		if (rest.startsWith('pieces/')) {
			const pieceId = group.pieces[rest.slice('pieces/'.length)];
			return auth && group.members.includes(auth) && pieceId ? respond(200, { group_id: group.id, piece_id: pieceId }) : respond(404);
		}
		if (rest.startsWith('pages/')) {
			const known = group.pages.includes(rest.slice('pages/'.length));
			return auth && group.members.includes(auth) && known ? respond(200, { group_id: group.id }) : respond(404);
		}
		if (rest === 'guest-auth') {
			if (group.password === null) return respond(403);
			if (body.password !== group.password) return respond(401);
			return respond(200, { join_code: JOIN_CODE, token: 'fresh-guest-token', piece_id: pieceFor(body.piece_slug), page_slug: pageFor(body.piece_slug) });
		}
		if (rest === 'guest-resume') {
			if (group.password === null) return respond(403);
			if (!(body.tokens as string[]).includes('valid-guest-token')) return respond(401);
			return respond(200, { join_code: JOIN_CODE, token: null, piece_id: pieceFor(body.piece_slug), page_slug: pageFor(body.piece_slug) });
		}
		return respond(404);
	}) as typeof fetch;
	return { fetchFn, calls };
}

function cookieJar(initial: Record<string, string> = {}) {
	const store = new Map(Object.entries(initial));
	const cookies = {
		get: (name: string) => store.get(name),
		getAll: () => [...store].map(([name, value]) => ({ name, value })),
		set: (name: string, value: string) => void store.set(name, value),
		delete: (name: string) => void store.delete(name)
	} as unknown as Cookies;
	return { cookies, store };
}

async function thrown(promise: Promise<unknown>): Promise<{ status: number; location?: string }> {
	try {
		await promise;
	} catch (err) {
		return err as { status: number; location?: string };
	}
	throw new Error('expected a redirect or error to be thrown');
}

function passwordRequest(password: string): Request {
	const form = new FormData();
	form.set('password', password);
	return new Request('https://divisi.test/sfcc?/unlock', { method: 'POST', body: form });
}

let group: Group;
beforeEach(() => {
	group = structuredClone(sfcc);
});

describe('loadNicknameGate', () => {
	const ctx = (fetchFn: typeof fetch, cookies: Cookies, extra: Partial<Parameters<typeof loadNicknameGate>[0]> = {}) => ({
		nickname: 'sfcc',
		segment: null,
		token: null,
		cookies,
		fetch: fetchFn,
		search: '',
		...extra
	});

	it('404s an unknown nickname', async () => {
		const { fetchFn } = fakeBackend(group);
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookieJar().cookies, { nickname: 'nope' })));
		expect(err.status).toBe(404);
	});

	it('shows a password group its prompt, with only name and flag', async () => {
		const { fetchFn, calls } = fakeBackend(group);
		const { gate } = await loadNicknameGate(ctx(fetchFn, cookieJar().cookies));
		expect(gate).toEqual({
			nickname: 'sfcc',
			segment: null,
			groupName: 'San Francisco City Chorus',
			passwordRequired: true,
			loggedIn: false
		});
		// No guest cookies at all: no resume round trip.
		expect(calls).toEqual(['GET /nicknames/sfcc/public']);
	});

	it('never lets a no-password group through, even holding guest cookies', async () => {
		group.password = null;
		const { fetchFn, calls } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		const { gate } = await loadNicknameGate(ctx(fetchFn, cookies, { segment: 'carpool' }));
		expect(gate.passwordRequired).toBe(false);
		expect(JSON.stringify(gate)).not.toContain(JOIN_CODE);
		expect(calls.some((c) => c.includes('guest-resume') || c.includes('guest-auth'))).toBe(false);
	});

	it('sends a returning guest to the guest view on the requested tab', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookies, { segment: 'carpool' })));
		expect(err).toMatchObject({ status: 303, location: `/join/${JOIN_CODE}?tab=carpool` });
	});

	it('drops a tab guests do not have', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookies, { segment: 'members' })));
		expect(err).toMatchObject({ status: 303, location: `/join/${JOIN_CODE}` });
	});

	it('falls back to the guest player with ?code= when a full load reached the gate anyway', async () => {
		// `reroute` normally renders this piece link as the player in place;
		// landing here on a full load means that lookup blipped.
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookies, { segment: 'der-abend' })));
		expect(err).toMatchObject({ status: 303, location: `/piece/piece-1?code=${JOIN_CODE}` });
	});

	it('sends a signed-in non-member holding a guest cookie on a piece link to the player with ?code=', async () => {
		// `reroute` never renders a piece in place for a session that isn't
		// a member's, so this is their normal way in, not a fallback.
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookies, { token: 'someone-else', segment: 'der-abend' })));
		expect(err).toMatchObject({ status: 303, location: `/piece/piece-1?code=${JOIN_CODE}` });
	});

	it('404s a returning guest on a piece the guest view does not have', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookies, { segment: 'old-song' })));
		expect(err.status).toBe(404);
	});

	it('sends a member straight to the group page on the requested tab', async () => {
		const { fetchFn } = fakeBackend(group);
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookieJar().cookies, { token: 'member-token', segment: 'weekly-notes' })));
		expect(err).toMatchObject({ status: 303, location: '/groups/group-1?tab=weeklyNotes' });
	});

	it('404s a member on a slug that is not one of their pieces', async () => {
		const { fetchFn } = fakeBackend(group);
		const err = await thrown(loadNicknameGate(ctx(fetchFn, cookieJar().cookies, { token: 'member-token', segment: 'nope' })));
		expect(err.status).toBe(404);
	});

	it('shows a signed-in non-member the gate, flagged as logged in', async () => {
		group.password = null;
		const { fetchFn } = fakeBackend(group);
		const { gate } = await loadNicknameGate(ctx(fetchFn, cookieJar().cookies, { token: 'someone-else' }));
		expect(gate).toMatchObject({ passwordRequired: false, loggedIn: true });
	});
});

describe('unlockNicknameGate', () => {
	it('right password on a tab URL: sets the guest cookie and reloads that clean URL', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies, store } = cookieJar();
		const err = await thrown(unlockNicknameGate('sfcc', 'carpool', passwordRequest('s3cret'), cookies, fetchFn));
		expect(err).toMatchObject({ status: 303, location: '/sfcc/carpool' });
		expect(store.get(`divisi_guest_${JOIN_CODE}`)).toBe('fresh-guest-token');
	});

	it('right password on the bare URL reloads it', async () => {
		const { fetchFn } = fakeBackend(group);
		const err = await thrown(unlockNicknameGate('sfcc', null, passwordRequest('s3cret'), cookieJar().cookies, fetchFn));
		expect(err).toMatchObject({ status: 303, location: '/sfcc' });
	});

	it('right password on a piece URL: sets the cookie and reloads that clean URL, no code in it', async () => {
		const { fetchFn, calls } = fakeBackend(group);
		const { cookies, store } = cookieJar();
		const err = await thrown(unlockNicknameGate('sfcc', 'der-abend', passwordRequest('s3cret'), cookies, fetchFn));
		expect(err).toMatchObject({ status: 303, location: '/sfcc/der-abend' });
		expect(store.get(`divisi_guest_${JOIN_CODE}`)).toBe('fresh-guest-token');
		expect(calls).toEqual(['POST /nicknames/sfcc/guest-auth']);
	});

	it('right password on a piece URL while signed in as a non-member: the guest player with ?code=', async () => {
		const { fetchFn } = fakeBackend(group);
		const err = await thrown(
			unlockNicknameGate('sfcc', 'der-abend', passwordRequest('s3cret'), cookieJar().cookies, fetchFn, 'someone-else')
		);
		expect(err).toMatchObject({ status: 303, location: `/piece/piece-1?code=${JOIN_CODE}` });
	});

	it('right password on an unknown piece lands on the group', async () => {
		const { fetchFn } = fakeBackend(group);
		const err = await thrown(unlockNicknameGate('sfcc', 'nope', passwordRequest('s3cret'), cookieJar().cookies, fetchFn));
		expect(err).toMatchObject({ status: 303, location: '/sfcc' });
	});

	it('wrong password: a 401 failure, no cookie', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies, store } = cookieJar();
		const result = await unlockNicknameGate('sfcc', null, passwordRequest('nope'), cookies, fetchFn);
		expect(result).toMatchObject({ status: 401, data: { unlockError: 'wrong' } });
		expect(store.size).toBe(0);
	});

	it('no-password group: refused, no cookie, no code', async () => {
		group.password = null;
		const { fetchFn } = fakeBackend(group);
		const { cookies, store } = cookieJar();
		const result = await unlockNicknameGate('sfcc', null, passwordRequest('anything'), cookies, fetchFn);
		expect(result).toMatchObject({ status: 403, data: { unlockError: 'no_guest_access' } });
		expect(store.size).toBe(0);
	});

	it('throttled: reports it', async () => {
		const fetchFn = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch;
		const result = await unlockNicknameGate('sfcc', null, passwordRequest('x'), cookieJar().cookies, fetchFn);
		expect(result).toMatchObject({ status: 429, data: { unlockError: 'throttled' } });
	});
});

describe('resolveCleanPath (the reroute answer)', () => {
	it('member: group page for the bare URL and tabs, player for a piece', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar();
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: null }, 'member-token', cookies, fetchFn)).toBe('/groups/group-1');
		expect(await resolveCleanPath({ nickname: 'SFCC', segment: 'carpool' }, 'member-token', cookies, fetchFn)).toBe('/groups/group-1');
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'der-abend' }, 'member-token', cookies, fetchFn)).toBe('/piece/piece-1');
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'nope' }, 'member-token', cookies, fetchFn)).toBeNull();
	});

	it('returning guest: the guest view for the bare URL and tabs, the player (no code) for a shared piece', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: null }, null, cookies, fetchFn)).toBe(`/join/${JOIN_CODE}`);
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'carpool' }, null, cookies, fetchFn)).toBe(`/join/${JOIN_CODE}`);
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'der-abend' }, null, cookies, fetchFn)).toBe('/piece/piece-1');
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'old-song' }, null, cookies, fetchFn)).toBeNull();
	});

	it('guest piece links need a valid guest token', async () => {
		const { fetchFn } = fakeBackend(group);
		const stale = cookieJar({ divisi_guest_ABCD2345: 'stale' }).cookies;
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'der-abend' }, null, stale, fetchFn)).toBeNull();
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'der-abend' }, null, cookieJar().cookies, fetchFn)).toBeNull();
	});

	it('signed-in non-member holding a guest cookie: the guest view, but the gate for a piece', async () => {
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: null }, 'someone-else', cookies, fetchFn)).toBe(`/join/${JOIN_CODE}`);
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: 'der-abend' }, 'someone-else', cookies, fetchFn)).toBeNull();
	});

	it('everyone else stays on the gate, with no guest round trip when there are no guest cookies', async () => {
		const { fetchFn, calls } = fakeBackend(group);
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: null }, null, cookieJar().cookies, fetchFn)).toBeNull();
		expect(calls).toEqual([]);
		const stale = cookieJar({ divisi_guest_OTHER123: 'stale' }).cookies;
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: null }, null, stale, fetchFn)).toBeNull();
	});

	it('no-password group: nobody but members gets through', async () => {
		group.password = null;
		const { fetchFn } = fakeBackend(group);
		const { cookies } = cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' });
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: null }, null, cookies, fetchFn)).toBeNull();
		expect(await resolveCleanPath({ nickname: 'sfcc', segment: null }, 'member-token', cookies, fetchFn)).toBe('/groups/group-1');
	});
});

describe('custom pages on a clean URL', () => {
	const guestCookies = () => cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' }).cookies;
	const at = (segment: string) => ({ nickname: 'sfcc', segment });

	it('reroutes members to the group and returning guests to the guest view', async () => {
		const { fetchFn } = fakeBackend(group);
		const none = cookieJar().cookies;
		expect(await resolveCleanPath(at('private'), 'member-token', none, fetchFn)).toBe('/groups/group-1');
		expect(await resolveCleanPath(at('picnic'), null, guestCookies(), fetchFn)).toBe(`/join/${JOIN_CODE}`);
		expect(await resolveCleanPath(at('picnic'), 'someone-else', guestCookies(), fetchFn)).toBe(`/join/${JOIN_CODE}`);
		expect(await resolveCleanPath(at('private'), null, guestCookies(), fetchFn)).toBeNull();
		expect(await resolveCleanPath(at('picnic'), null, none, fetchFn)).toBeNull();
	});

	it('the gate sends whoever has access to the page, by ?tab=', async () => {
		const { fetchFn } = fakeBackend(group);
		const gate = (segment: string, token: string | null, cookies: Cookies) =>
			thrown(loadNicknameGate({ nickname: 'sfcc', segment, token, cookies, fetch: fetchFn, search: '' }));
		expect(await gate('private', 'member-token', cookieJar().cookies)).toMatchObject({ location: '/groups/group-1?tab=private' });
		expect(await gate('picnic', null, guestCookies())).toMatchObject({ location: `/join/${JOIN_CODE}?tab=picnic` });
		expect((await gate('private', null, guestCookies())).status).toBe(404);
	});

	it('unlocking goes back to the page, or to the group for one guests cannot open', async () => {
		const { fetchFn } = fakeBackend(group);
		const unlock = (segment: string) =>
			thrown(unlockNicknameGate('sfcc', segment, passwordRequest('s3cret'), cookieJar().cookies, fetchFn));
		expect(await unlock('picnic')).toMatchObject({ location: '/sfcc/picnic' });
		expect(await unlock('private')).toMatchObject({ location: '/sfcc' });
	});
});

describe('resumeGuestPieceAccess (the guest player on a clean URL)', () => {
	const guestCookies = () => cookieJar({ divisi_guest_ABCD2345: 'valid-guest-token' }).cookies;

	it('hands a returning guest the join code for the piece the clean URL names', async () => {
		const { fetchFn, calls } = fakeBackend(group);
		expect(await resumeGuestPieceAccess('/SFCC/der-abend', 'piece-1', guestCookies(), fetchFn)).toEqual({
			joinCode: JOIN_CODE,
			nickname: 'sfcc'
		});
		expect(calls).toEqual(['POST /nicknames/sfcc/guest-resume']);
	});

	it('leaves a bare /piece/{id} visit alone, with no Backend call', async () => {
		const { fetchFn, calls } = fakeBackend(group);
		expect(await resumeGuestPieceAccess('/piece/piece-1', 'piece-1', guestCookies(), fetchFn)).toBeNull();
		expect(await resumeGuestPieceAccess('/sfcc/carpool', 'piece-1', guestCookies(), fetchFn)).toBeNull();
		expect(await resumeGuestPieceAccess('/sfcc', 'piece-1', guestCookies(), fetchFn)).toBeNull();
		expect(calls).toEqual([]);
	});

	it('nothing without a valid guest token for the group', async () => {
		const { fetchFn } = fakeBackend(group);
		expect(await resumeGuestPieceAccess('/sfcc/der-abend', 'piece-1', cookieJar().cookies, fetchFn)).toBeNull();
		const stale = cookieJar({ divisi_guest_ABCD2345: 'stale' }).cookies;
		expect(await resumeGuestPieceAccess('/sfcc/der-abend', 'piece-1', stale, fetchFn)).toBeNull();
	});

	it('nothing when the slug names a different piece than the one rendering', async () => {
		const { fetchFn } = fakeBackend(group);
		expect(await resumeGuestPieceAccess('/sfcc/der-abend', 'piece-other', guestCookies(), fetchFn)).toBeNull();
		expect(await resumeGuestPieceAccess('/sfcc/old-song', 'piece-archived', guestCookies(), fetchFn)).toBeNull();
	});
});
