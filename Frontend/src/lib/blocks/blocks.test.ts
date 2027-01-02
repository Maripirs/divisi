import type { Component } from 'svelte';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomPageOut, PageBlockOut } from '$lib/server/backendTypes';

vi.mock('$app/forms', () => ({ enhance: () => ({}) }));
vi.mock('$app/navigation', () => ({ invalidateAll: async () => {} }));
vi.mock('$app/state', () => ({ page: { url: new URL('https://x/') } }));

const { default: AddBlockMenu } = await import('./AddBlockMenu.svelte');
const { default: BlockForm } = await import('./BlockForm.svelte');
const { default: BlockStack } = await import('./BlockStack.svelte');
const { default: PageEditor } = await import('./PageEditor.svelte');
const { default: Dummy } = await import('./testing/DummyBlock.svelte');
const { movedOrder } = await import('./blockOrder');
const { BLOCK_TYPES } = await import('./registry');
const { m } = await import('$lib/paraglide/messages');

const block = (
	id: string,
	type: string,
	config: Record<string, unknown> = {},
	responses: Record<string, unknown> | null = null
): PageBlockOut => ({ id, type, config, responses, response_count: 0 });
const target = { url: '/groups/g1/block-responses' };
const words = (id: string, text: string) => block(id, 'text', { text });
const page = (...blocks: PageBlockOut[]): CustomPageOut => ({
	id: 'p1',
	group_id: 'g1',
	title: 'Picnic',
	slug: 'picnic',
	audience: 'members',
	min_identity: 'anyone',
	blocks
});
const html = (component: Component<any>, props: Record<string, unknown>) => render(component, { props }).body;

describe('the block registry is the only thing a new type touches', () => {
	beforeEach(() => {
		BLOCK_TYPES.set('counter', {
			label: () => 'Counter',
			description: () => 'Counts things.',
			icon: 'M1 2h3',
			emptyConfig: () => ({ start: 7 }),
			View: Dummy,
			Editor: Dummy
		});
	});
	afterEach(() => void BLOCK_TYPES.delete('counter'));

	it('the Add block menu lists it after the built-in types', () => {
		const menu = html(AddBlockMenu, { first: true, onPick: () => {} });
		const at = ['Counter', m.blocks_checklist_label(), m.blocks_text_label()].map((label) => menu.indexOf(`>${label}<`));
		expect(at.every((i) => i > 0)).toBe(true);
		expect(at).toEqual([...at].sort((a, b) => b - a));
		expect(menu).toContain('Counts things.');
		expect(menu).toContain('d="M1 2h3"');
	});

	it('pages show it with its own View, for readers and in the editor', () => {
		const withCounter = page(words('a', 'Hello'), block('b', 'counter', { start: 3 }));
		for (const body of [html(BlockStack, { page: withCounter }), html(PageEditor, { target, page: withCounter })]) {
			expect(body).toContain('Hello');
			expect(body).toContain('dummy {"start":3}');
		}
		expect(html(PageEditor, { target, page: withCounter })).toContain(m.blocks_edit({ block: 'Counter' }));
	});

	it('the editor form starts from its empty config and its own Editor', () => {
		const form = html(BlockForm, { pageId: 'p1', type: 'counter', onClose: () => {} });
		expect(form).toContain('dummy {"start":7}');
		expect(form).toContain('value="counter"');
	});
});

describe('unknown block types', () => {
	it('show nothing, and leave the rest of the page alone', () => {
		const mixed = page(block('x', 'hologram', { text: 'secret' }), words('a', 'Hello'), block('y', 'constructor'));
		for (const body of [html(BlockStack, { page: mixed }), html(PageEditor, { target, page: mixed })]) {
			expect(body).toContain('Hello');
			expect(body).not.toContain('secret');
			expect(body.match(/<section/g)).toHaveLength(1);
		}
	});

	it('a page with nothing else reads as empty', () => {
		const strange = page(block('x', 'hologram'));
		expect(html(BlockStack, { page: strange })).toContain(m.custom_page_empty());
		expect(html(PageEditor, { target, page: strange })).toContain(m.blocks_add_first());
	});

	it('moving a block sends every id and steps over the unseen ones', () => {
		const blocks = [words('a', 'A'), block('x', 'hologram'), words('b', 'B'), words('c', 'C')];
		expect(movedOrder(blocks, 'b', -1)).toEqual(['b', 'a', 'x', 'c']);
		expect(movedOrder(blocks, 'a', 1)).toEqual(['x', 'b', 'a', 'c']);
		expect(movedOrder(blocks, 'b', 1)).toEqual(['a', 'x', 'c', 'b']);
		expect(movedOrder(blocks, 'a', -1)).toBeNull();
		expect(movedOrder(blocks, 'c', 1)).toBeNull();
	});
});

describe('the built-in types', () => {
	it('text never becomes markup', () => {
		const nasty = page(words('a', '<img src=x onerror=alert(1)> [x](javascript:alert) **<b>hi</b>**'));
		const body = html(BlockStack, { page: nasty });
		expect(body).not.toMatch(/<img|<b>|<a /);
		expect(body).toContain('&lt;img');
		expect(body).toContain('<strong');
	});

	it('a checklist renders its title and items, unticked on the server', () => {
		const list = page(block('a', 'checklist', { title: 'Bring', items: [{ id: 'i1', text: 'Folder' }] }));
		const body = html(BlockStack, { page: list });
		expect(body).toContain('Bring');
		expect(body).toContain('Folder');
		expect(body).toContain(m.blocks_checklist_local());
		expect(body).not.toContain('checked');
	});
});

describe('blocks people answer', () => {
	const signup = block(
		's',
		'signup',
		{
			title: 'Food',
			items: [
				{ id: 'i1', text: 'Salad', limit: 2 },
				{ id: 'i2', text: 'Drinks', limit: 1 },
				{ id: 'i3', text: 'Chairs', limit: null }
			]
		},
		{ counts: { i1: 1, i2: 2 }, mine: { i1: {} }, people: { i1: [{ name: 'Ana', id: 'r1' }], i2: [{ name: 'Ben' }, { name: 'Cy' }] } }
	);
	const poll = block(
		'p',
		'poll',
		{ question: 'When?', multiple: false, options: [{ id: 'o1', text: 'Sat' }, { id: 'o2', text: 'Sun' }] },
		{ counts: { o1: 3 }, mine: { o1: {} }, people: { o1: [{ name: 'Dora' }] } }
	);

	it('a sign-up shows names, counts and what each item offers this person', () => {
		const body = html(BlockStack, { page: page(signup), target });
		for (const words of ['Ana', 'Ben', '1 of 2', '2 of 1', 'Signed up: 0']) expect(body).toContain(words);
		expect(body).toContain(`aria-label="${m.groups_remove_me()}: Salad"`);
		expect(body).toContain(`aria-label="${m.blocks_signup_full()}: Drinks"`);
		expect(body).toContain(`aria-label="${m.responsibilities_sign_me_up()}: Chairs"`);
	});

	it('removing someone is for admin view only', () => {
		const remove = m.blocks_signup_remove_person({ name: 'Ana' });
		expect(html(PageEditor, { page: page(signup), target })).toContain(remove);
		expect(html(BlockStack, { page: page(signup), target })).not.toContain(remove);
	});

	it('a poll shows totals, and names in admin view only', () => {
		const member = html(BlockStack, { page: page(poll), target });
		expect(member).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Sat/s);
		expect(member).toContain(m.blocks_poll_votes({ count: 3 }));
		expect(member).not.toContain('Dora');
		expect(html(PageEditor, { page: page(poll), target })).toContain('Dora');
	});

	it('without anywhere to answer they only read', () => {
		expect(html(PageEditor, { page: page(signup), target: null })).not.toContain(m.blocks_signup_remove_person({ name: 'Ana' }));
		const body = html(BlockStack, { page: page(signup, poll) });
		expect(body).toContain('Ana');
		expect(body).not.toContain(m.responsibilities_sign_me_up());
		expect(body.match(/<button[^>]*>/g)?.every((tag) => tag.includes('disabled'))).toBe(true);
	});
});
