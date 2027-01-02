import { BULLET_RE } from './richText';

/** What the Text editor's buttons do to its textarea: pure functions from a
 * text and a selection to a new text and selection. */

export interface TextEdit {
	text: string;
	start: number;
	end: number;
}

export type Mark = '**' | '_';

const isWrapped = (s: string, mark: Mark) =>
	s.length > 2 * mark.length && s.startsWith(mark) && s.endsWith(mark);

/** Bold or italic on the selection, or the word at the cursor, or
 * `placeholder` when there is neither. A second press undoes it. Each line
 * is marked on its own, after its bullet, since a mark can't span lines. */
export function toggleMark({ text, start, end }: TextEdit, mark: Mark, placeholder: string): TextEdit {
	if (start === end) {
		while (start > 0 && /\S/.test(text[start - 1])) start--;
		while (end < text.length && /\S/.test(text[end])) end++;
	}
	while (start < end && /\s/.test(text[start])) start++;
	while (end > start && /\s/.test(text[end - 1])) end--;
	if (start === end) {
		const inner = start + mark.length;
		return {
			text: text.slice(0, start) + mark + placeholder + mark + text.slice(end),
			start: inner,
			end: inner + placeholder.length
		};
	}

	const n = mark.length;
	if (text.slice(start - n, start) === mark && text.slice(end, end + n) === mark && start >= n) {
		return { text: text.slice(0, start - n) + text.slice(start, end) + text.slice(end + n), start: start - n, end: end - n };
	}

	const lines = text
		.slice(start, end)
		.split('\n')
		.map((line) => {
			const bullet = line.match(BULLET_RE)?.[0] ?? '';
			return { bullet, words: line.slice(bullet.length).trimEnd() };
		});
	const undo = lines.every(({ words }) => !words || isWrapped(words, mark));
	const changed = lines
		.map(({ bullet, words }) => {
			if (!words || (!undo && isWrapped(words, mark))) return bullet + words;
			return bullet + (undo ? words.slice(n, -n) : mark + words + mark);
		})
		.join('\n');
	return { text: text.slice(0, start) + changed + text.slice(end), start, end: start + changed.length };
}

/** Turns the selected lines into bullets, or back. */
export function toggleList({ text, start, end }: TextEdit): TextEdit {
	const from = text.lastIndexOf('\n', start - 1) + 1;
	const to = text.indexOf('\n', end) === -1 ? text.length : text.indexOf('\n', end);
	const lines = text.slice(from, to).split('\n');
	const undo = lines.some((line) => line.trim()) && lines.every((line) => !line.trim() || BULLET_RE.test(line));
	const changed = lines
		.map((line) => {
			if (undo) return line.replace(BULLET_RE, '');
			return (line.trim() || lines.length === 1) && !BULLET_RE.test(line) ? `- ${line}` : line;
		})
		.join('\n');
	const caret = from + changed.length;
	return { text: text.slice(0, from) + changed + text.slice(to), start: start === end ? caret : from, end: caret };
}

/** Enter inside a bullet starts the next one; on an empty bullet it ends the
 * list. `null` means a plain new line. */
export function continueList({ text, start, end }: TextEdit): TextEdit | null {
	const from = text.lastIndexOf('\n', start - 1) + 1;
	const line = text.slice(from, start);
	const bullet = line.match(/^\s*[-*•] /)?.[0];
	if (!bullet) return null;
	if (line === bullet) return { text: text.slice(0, from) + text.slice(end), start: from, end: from };
	const at = start + 1 + bullet.length;
	return { text: `${text.slice(0, start)}\n${bullet}${text.slice(end)}`, start: at, end: at };
}

/** A typed or pasted address as a link target: `sfcc.org` gets `https://`, an
 * email address `mailto:`. `null` for anything the Backend would refuse. */
export function linkTarget(raw: string): string | null {
	const typed = raw.trim().replace(/\s/g, '%20').replace(/\(/g, '%28').replace(/\)/g, '%29');
	if (/^(https?:\/\/[^/]|mailto:[^@]+@)/i.test(typed)) return typed;
	if (/^[a-z][a-z0-9+.-]*:/i.test(typed)) return null;
	if (/^[^@/]+@[^@/]+\.[^@/]+$/.test(typed)) return `mailto:${typed}`;
	return /^[^/.]+\.[^/]/.test(typed) ? `https://${typed}` : null;
}

export function insertLink({ text, start, end }: TextEdit, label: string, target: string): TextEdit {
	const words = label.replace(/[[\]\n]/g, ' ').trim() || target.replace(/^mailto:/i, '');
	const link = `[${words}](${target})`;
	const at = start + link.length;
	return { text: text.slice(0, start) + link + text.slice(end), start: at, end: at };
}
