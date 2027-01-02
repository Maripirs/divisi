import { describe, expect, it } from 'vitest';
import { parseInline, parseRichText, type Inline } from './richText';
import { continueList, insertLink, linkTarget, toggleList, toggleMark, type TextEdit } from './textEdits';

/** The tree as compact text: `b(...)`, `i(...)`, `a<href>(...)`. */
const show = (nodes: Inline[]): string =>
	nodes
		.map((n) => {
			if (n.kind === 'text') return n.text;
			if (n.kind === 'link') return `a<${n.href}>(${show(n.children)})`;
			return `${n.kind[0]}(${show(n.children)})`;
		})
		.join('');
const inline = (source: string) => show(parseInline(source));

describe('parseInline', () => {
	it.each([
		['plain', 'plain'],
		['a **b** c', 'a b(b) c'],
		['_a_ and *b*', 'i(a) and i(b)'],
		['**bold _both_**', 'b(bold i(both))'],
		['**[site](https://x.org)**', 'b(a<https://x.org>(site))'],
		['[**site**](https://x.org)', 'a<https://x.org>(b(site))'],
		['[mail](mailto:a@b.org)', 'a<mailto:a@b.org>(mail)'],
		['See https://x.org/a_b_c.', 'See a<https://x.org/a_b_c>(https://x.org/a_b_c).'],
		['(https://x.org)', '(a<https://x.org>(https://x.org))']
	])('formats %s', (source, expected) => expect(inline(source)).toBe(expected));

	it.each([
		'snake_case_name',
		'2 * 3 * 4',
		'5 ** 6',
		'**open',
		'[x](see below)',
		'[x](javascript:alert)',
		'[x](JaVaScRiPt:alert)',
		'[x](data:text/html,hi)',
		'[x](//evil.org)',
		'[x](/relative)',
		'<script>alert(1)</script>'
	])('leaves %s as plain words', (source) => expect(inline(source)).toBe(source));

	it('copes with long odd input quickly', () => {
		const started = performance.now();
		for (const bit of ['*a', '_a ', '**a ', '[a](', '**', '[']) parseInline(bit.repeat(10_000 / bit.length));
		expect(performance.now() - started).toBeLessThan(2000);
	});
});

describe('parseRichText', () => {
	it('splits paragraphs and lists, even with no blank line between them', () => {
		const blocks = parseRichText('Bring:\n- one\n- **two**\n\nThanks\nAnna');
		expect(blocks.map((b) => [b.kind, b.lines.map(show)])).toEqual([
			['paragraph', ['Bring:']],
			['list', ['one', 'b(two)']],
			['paragraph', ['Thanks', 'Anna']]
		]);
	});
});

/** `|` marks the selection's ends (or one cursor). */
function at(marked: string): TextEdit {
	const start = marked.indexOf('|');
	const text = marked.replaceAll('|', '');
	const end = marked.lastIndexOf('|');
	return { text, start, end: end === start ? start : end - 1 };
}
const mark = ({ text, start, end }: TextEdit) =>
	text.slice(0, start) + '|' + (end > start ? text.slice(start, end) + '|' : '') + text.slice(end);

describe('the editor buttons', () => {
	it('bold wraps the selection, and a second press undoes it', () => {
		const once = toggleMark(at('say |hello |you'), '**', 'x');
		expect(mark(once)).toBe('say |**hello**| you');
		expect(mark(toggleMark(once, '**', 'x'))).toBe('say |hello| you');
		expect(mark(toggleMark(at('say **|hello|** you'), '**', 'x'))).toBe('say |hello| you');
	});

	it('with no selection, takes the word at the cursor or adds a placeholder', () => {
		expect(mark(toggleMark(at('say he|llo you'), '_', 'x'))).toBe('say |_hello_| you');
		expect(mark(toggleMark(at('say | '), '**', 'your text'))).toBe('say **|your text|** ');
		expect(mark(toggleMark(at('|'), '**', 'your text'))).toBe('**|your text|**');
	});

	it('marks each selected line on its own, after its bullet', () => {
		expect(toggleMark(at('|- one\n\n- two|'), '**', 'x').text).toBe('- **one**\n\n- **two**');
	});

	it('list bullets the selected lines, and back', () => {
		const once = toggleList(at('Bring\no|ne\ntw|o'));
		expect(once.text).toBe('Bring\n- one\n- two');
		expect(toggleList(once).text).toBe('Bring\none\ntwo');
		expect(mark(toggleList(at('|')))).toBe('- |');
	});

	it('Enter continues a list, and ends it on an empty bullet', () => {
		expect(mark(continueList(at('- one|'))!)).toBe('- one\n- |');
		expect(mark(continueList(at('- one\n- |'))!)).toBe('- one\n|');
		expect(continueList(at('one|'))).toBeNull();
	});

	it('turns what people type into a link target, or refuses it', () => {
		expect(linkTarget(' sfcc.org/tour ')).toBe('https://sfcc.org/tour');
		expect(linkTarget('anna@sfcc.org')).toBe('mailto:anna@sfcc.org');
		expect(linkTarget('http://x.org/a_(b)')).toBe('http://x.org/a_%28b%29');
		for (const bad of ['', 'hello', 'javascript:alert(1)', 'data:x', '/home', '//x.org', 'https://']) expect(linkTarget(bad), bad).toBeNull();
	});

	it('inserts a link that reads back as one', () => {
		const edit = insertLink(at('See |our [site]| now'), 'our [site]', 'https://x.org');
		expect(edit.text).toBe('See [our  site](https://x.org) now');
		expect(inline(edit.text)).toBe('See a<https://x.org>(our  site) now');
		expect(insertLink(at('|'), ' ', 'mailto:a@b.org').text).toBe('[a@b.org](mailto:a@b.org)');
	});
});
