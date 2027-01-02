import { LINK_SCHEME_RE } from '$lib/utils/noteMarkdown';

/** The Text block's formatting: a small Markdown subset (bold, italic,
 * "- " bullets, links, bare web addresses) parsed into a tree that
 * `RichText.svelte` renders as elements. No HTML string exists at any
 * point, so a tag in the text can only ever show as text. */

export type Inline =
	| { kind: 'text'; text: string }
	| { kind: 'bold' | 'italic'; children: Inline[] }
	| { kind: 'link'; href: string; children: Inline[] };

export interface RichTextBlock {
	kind: 'paragraph' | 'list';
	/** A paragraph's lines, or a list's items. */
	lines: Inline[][];
}

export const BULLET_RE = /^\s*[-*•]\s+/;

// Link, bare address, **bold**, *italic*, _italic_. No lookbehind: older
// iPhones fail to parse it at all.
const TOKEN_RE =
	/\[([^[\]\n]+)\]\(([^()\s]+)\)|(https?:\/\/[^\s<>]+)|\*\*(\S(?:.*?\S)?)\*\*|\*([^\s*](?:[^*]*[^\s*])?)\*|_([^\s_](?:[^_]*[^\s_])?)_/gi;

const isWordChar = (char: string | undefined) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

export function parseInline(source: string, links = true): Inline[] {
	const out: Inline[] = [];
	let done = 0;
	const re = new RegExp(TOKEN_RE);
	for (let match = re.exec(source); match; match = re.exec(source)) {
		const [whole, label, target, bare, bold, star, underscore] = match;
		let end = match.index + whole.length;
		let node: Inline | null = null;
		if (label !== undefined) {
			if (links && LINK_SCHEME_RE.test(target)) node = { kind: 'link', href: target, children: parseInline(label, false) };
		} else if (bare !== undefined) {
			// The full stop or bracket after an address isn't part of it.
			const href = bare.replace(/[.,;:!?'")\]*_]+$/, '');
			end = match.index + href.length;
			if (links) node = { kind: 'link', href, children: [{ kind: 'text', text: href }] };
		} else if (bold !== undefined) {
			node = { kind: 'bold', children: parseInline(bold, links) };
		} else if (star !== undefined) {
			node = { kind: 'italic', children: parseInline(star, links) };
		} else if (!isWordChar(source[match.index - 1]) && !isWordChar(source[end])) {
			// Not inside a word: `snake_case_name` is no formatting.
			node = { kind: 'italic', children: parseInline(underscore, links) };
		} else {
			end = match.index + 1;
		}
		re.lastIndex = end;
		if (!node) continue;
		if (match.index > done) out.push({ kind: 'text', text: source.slice(done, match.index) });
		out.push(node);
		done = end;
	}
	if (done < source.length) out.push({ kind: 'text', text: source.slice(done) });
	return out;
}

export function parseRichText(source: string): RichTextBlock[] {
	const blocks: RichTextBlock[] = [];
	let open = null as RichTextBlock | null;
	for (const line of source.split(/\r?\n/)) {
		if (!line.trim()) {
			open = null;
			continue;
		}
		const kind = BULLET_RE.test(line) ? 'list' : 'paragraph';
		if (open?.kind !== kind) {
			open = { kind, lines: [] };
			blocks.push(open);
		}
		open.lines.push(parseInline(line.replace(BULLET_RE, '').trim()));
	}
	return blocks;
}
