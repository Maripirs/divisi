import type { Component } from 'svelte';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CustomPageOut, PageBlockOut } from '$lib/server/backendTypes';

vi.mock('$app/forms', () => ({ enhance: () => ({}) }));
vi.mock('$app/navigation', () => ({ invalidateAll: async () => {} }));

const { default: AddBlockMenu } = await import('./AddBlockMenu.svelte');
const { default: BlockForm } = await import('./BlockForm.svelte');
const { default: BlockStack } = await import('./BlockStack.svelte');
const { default: PageEditor } = await import('./PageEditor.svelte');
const { default: Dummy } = await import('./testing/DummyBlock.svelte');
const { movedOrder } = await import('./blockOrder');
const { BLOCK_TYPES } = await import('./registry');
const { m } = await import('$lib/paraglide/messages');

const block = (id: string, type: string, config: Record<string, unknown> = {}): PageBlockOut => ({ id, type, config });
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
		for (const body of [html(BlockStack, { page: withCounter }), html(PageEditor, { page: withCounter })]) {
			expect(body).toContain('Hello');
			expect(body).toContain('dummy {"start":3}');
		}
		expect(html(PageEditor, { page: withCounter })).toContain(m.blocks_edit({ block: 'Counter' }));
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
		for (const body of [html(BlockStack, { page: mixed }), html(PageEditor, { page: mixed })]) {
			expect(body).toContain('Hello');
			expect(body).not.toContain('secret');
			expect(body.match(/<section/g)).toHaveLength(1);
		}
	});

	it('a page with nothing else reads as empty', () => {
		const strange = page(block('x', 'hologram'));
		expect(html(BlockStack, { page: strange })).toContain(m.custom_page_empty());
		expect(html(PageEditor, { page: strange })).toContain(m.blocks_add_first());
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
