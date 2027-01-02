import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
	APP_TOP_LEVEL_SEGMENTS,
	GROUP_TAB_SEGMENTS,
	cleanTabUrl,
	groupHref,
	groupTabHref,
	guestCleanNickname,
	guestPieceHref,
	guestTabForSegment,
	guestTabFromPath,
	isNicknameShaped,
	isRerouteTarget,
	isTabSegment,
	memberTabForSegment,
	memberTabFromPath,
	parseCleanPath,
	pieceHref,
	segmentForMemberTab,
	segmentFromPath
} from './cleanUrls';

const routesDir = new URL('../routes', import.meta.url);
const staticDir = new URL('../../static', import.meta.url);

describe('APP_TOP_LEVEL_SEGMENTS', () => {
	it('covers every top-level route directory, so reroute never looks one up as a nickname', () => {
		const routeDirs = readdirSync(routesDir).filter(
			(name) => statSync(new URL(`../routes/${name}`, import.meta.url)).isDirectory() && !name.startsWith('[')
		);
		expect(routeDirs.length).toBeGreaterThan(5);
		for (const dir of routeDirs) expect(APP_TOP_LEVEL_SEGMENTS.has(dir), dir).toBe(true);
	});

	it('covers every static/ entry', () => {
		for (const entry of readdirSync(staticDir).filter((e) => !e.startsWith('.'))) expect(APP_TOP_LEVEL_SEGMENTS.has(entry), entry).toBe(true);
	});
});

describe('isNicknameShaped', () => {
	it.each(['sfcc', 'SFCC', 'sf-city-2', 'ab', 'a'.repeat(40)])('accepts %s', (value) => {
		expect(isNicknameShaped(value)).toBe(true);
	});
	it.each(['a', 'a'.repeat(41), '-sfcc', 'sfcc-', 'sf--cc', 'sf_cc', 'robots.txt', 'café', ''])('rejects %s', (value) => {
		expect(isNicknameShaped(value)).toBe(false);
	});
});

describe('parseCleanPath', () => {
	it('parses a bare nickname, with or without a trailing slash', () => {
		expect(parseCleanPath('/sfcc')).toEqual({ nickname: 'sfcc', segment: null });
		expect(parseCleanPath('/sfcc/')).toEqual({ nickname: 'sfcc', segment: null });
	});

	it('parses a tab or piece segment', () => {
		expect(parseCleanPath('/sfcc/carpool')).toEqual({ nickname: 'sfcc', segment: 'carpool' });
		expect(parseCleanPath('/sfcc/der-abend-2')).toEqual({ nickname: 'sfcc', segment: 'der-abend-2' });
	});

	it('ignores every app route, static file, and locale prefix', () => {
		for (const path of ['/', '/home', '/login', '/groups/abc', '/piece/abc', '/join/ABCD1234', '/es', '/es/home', '/api/clean-url', '/favicon.ico', '/robots.txt', '/soundfonts/x', '/_app/immutable']) {
			expect(parseCleanPath(path), path).toBeNull();
		}
	});

	it('rejects deeper paths and odd segments', () => {
		expect(parseCleanPath('/sfcc/der-abend/file')).toBeNull();
		expect(parseCleanPath('/sfcc/der.abend')).toBeNull();
		expect(parseCleanPath('/sfcc/der--abend')).toBeNull();
		expect(parseCleanPath('/s')).toBeNull();
	});
});

describe('tab segment mapping', () => {
	it('matches the Backend GROUP_TAB_SEGMENTS list exactly', () => {
		// Read straight from the Backend source so the two lists can't drift.
		const backend = readFileSync(new URL('../../../Backend/app/services/clean_urls.py', import.meta.url), 'utf8');
		const block = backend.match(/GROUP_TAB_SEGMENTS: tuple\[str, \.\.\.\] = \(([\s\S]*?)\)/)?.[1] ?? '';
		const backendSegments = [...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
		expect(backendSegments.length).toBeGreaterThan(0);
		expect(GROUP_TAB_SEGMENTS.map((t) => t.segment)).toEqual(backendSegments);
	});

	it('maps readable segments to member and guest tab keys', () => {
		expect(memberTabForSegment('homework')).toBe('primary');
		expect(memberTabForSegment('weekly-notes')).toBe('weeklyNotes');
		expect(memberTabForSegment('Carpool')).toBe('carpool');
		expect(memberTabForSegment('der-abend')).toBeNull();
		expect(memberTabForSegment(null)).toBeNull();
		expect(guestTabForSegment('homework')).toBe('homework');
		expect(guestTabForSegment('weekly-notes')).toBe('weeklyNotes');
		// Guests have no Members or Teams tab.
		expect(guestTabForSegment('members')).toBeNull();
		expect(guestTabForSegment('teams')).toBeNull();
	});

	it('round-trips every member tab', () => {
		for (const { segment, member } of GROUP_TAB_SEGMENTS) {
			expect(segmentForMemberTab(member)).toBe(segment);
			expect(isTabSegment(segment)).toBe(true);
		}
		expect(isTabSegment('der-abend')).toBe(false);
		expect(isTabSegment(null)).toBe(false);
	});

	it('reads the tab back out of a clean URL', () => {
		expect(memberTabFromPath('/sfcc/responsibilities')).toBe('responsibilities');
		expect(memberTabFromPath('/sfcc')).toBeNull();
		expect(memberTabFromPath('/groups/abc')).toBeNull();
		expect(guestTabFromPath('/sfcc/carpool')).toBe('carpool');
		expect(guestTabFromPath('/sfcc/der-abend')).toBeNull();
	});
});

describe('link builders', () => {
	const named = { id: 'g1', nickname: 'sfcc' };
	const plain = { id: 'g1', nickname: null };

	it('prefers the clean URL and falls back to the old one', () => {
		expect(groupHref(named)).toBe('/sfcc');
		expect(groupHref(plain)).toBe('/groups/g1');
		expect(groupHref({ id: 'g1' })).toBe('/groups/g1');
		expect(groupTabHref(named, 'weeklyNotes')).toBe('/sfcc/weekly-notes');
		expect(groupTabHref(named, 'primary')).toBe('/sfcc/homework');
		expect(groupTabHref(plain, 'responsibilities')).toBe('/groups/g1?tab=responsibilities');
	});

	it('builds piece links only when both nickname and slug exist', () => {
		expect(pieceHref({ piece_id: 'p1', slug: 'der-abend' }, named)).toBe('/sfcc/der-abend');
		expect(pieceHref({ piece_id: 'p1', slug: 'der-abend' }, named, '?defaultTempo=90')).toBe('/sfcc/der-abend?defaultTempo=90');
		expect(pieceHref({ piece_id: 'p1', slug: null }, named)).toBe('/piece/p1');
		expect(pieceHref({ piece_id: 'p1', slug: 'der-abend' }, plain)).toBe('/piece/p1');
		expect(pieceHref({ piece_id: 'p1' }, undefined, '?x=1')).toBe('/piece/p1?x=1');
	});

	it('merges an extra query into either form of group link', () => {
		expect(groupHref(named, '?view=admin')).toBe('/sfcc?view=admin');
		expect(groupHref(plain, '?view=admin')).toBe('/groups/g1?view=admin');
		expect(groupTabHref(named, 'tracks', '?view=admin')).toBe('/sfcc/tracks?view=admin');
		expect(groupTabHref(plain, 'tracks', '?view=admin')).toBe('/groups/g1?tab=tracks&view=admin');
		expect(groupTabHref(plain, 'tracks', '')).toBe('/groups/g1?tab=tracks');
	});

	it('guest clean links only for a logged-out guest already on the clean URL', () => {
		expect(guestCleanNickname('/SFCC', false)).toBe('sfcc');
		expect(guestCleanNickname('/sfcc/tracks', false)).toBe('sfcc');
		expect(guestCleanNickname('/join/ABCD2345', false)).toBeNull();
		expect(guestCleanNickname('/sfcc', true)).toBeNull();
	});

	it('builds guest piece links: clean with a nickname and slug, else the join-code player', () => {
		const piece = { piece_id: 'p1', slug: 'der-abend' };
		expect(guestPieceHref(piece, 'ABCD2345', 'sfcc')).toBe('/sfcc/der-abend');
		expect(guestPieceHref(piece, 'ABCD2345', 'sfcc', '?defaultTempo=90')).toBe('/sfcc/der-abend?defaultTempo=90');
		expect(guestPieceHref(piece, 'ABCD2345', null, '?defaultTempo=90')).toBe('/piece/p1?code=ABCD2345&defaultTempo=90');
		expect(guestPieceHref({ piece_id: 'p1', slug: null }, 'ABCD2345', 'sfcc')).toBe('/piece/p1?code=ABCD2345');
		expect(guestPieceHref({ piece_id: 'p1' }, 'ABCD2345', null)).toBe('/piece/p1?code=ABCD2345');
	});

	it('builds the tab-switch address bar URL, keeping other params and dropping ?tab=', () => {
		const current = new URL('https://divisi.maripi.net/groups/g1?tab=tracks&view=admin');
		expect(cleanTabUrl(current, 'sfcc', 'carpool')).toBe('/sfcc/carpool?view=admin');
		expect(cleanTabUrl(new URL('https://x/sfcc'), 'sfcc', 'primary')).toBe('/sfcc/homework');
		expect(cleanTabUrl(current, null, 'carpool')).toBeNull();
	});

	it('gives a custom page its slug as the address, or as ?tab=', () => {
		expect(cleanTabUrl(new URL('https://x/sfcc/about?view=admin'), 'sfcc', 'page:picnic')).toBe('/sfcc/picnic?view=admin');
		expect(groupTabHref(named, 'page:picnic')).toBe('/sfcc/picnic');
		expect(groupTabHref(plain, 'page:picnic')).toBe('/groups/g1?tab=picnic');
		expect(segmentFromPath('/sfcc/picnic')).toBe('picnic');
		expect(segmentFromPath('/groups/abc')).toBeNull();
	});
});

describe('isRerouteTarget', () => {
	it('accepts only the three app route shapes', () => {
		expect(isRerouteTarget('/groups/3f2a-11')).toBe(true);
		expect(isRerouteTarget('/piece/abc')).toBe(true);
		expect(isRerouteTarget('/join/ABCD1234')).toBe(true);
		for (const bad of [null, 42, '', '/home', 'https://evil.example/groups/x', '/groups/x/../admin', '/groups/', '//groups/x']) {
			expect(isRerouteTarget(bad)).toBe(false);
		}
	});
});
