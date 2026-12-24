import type { SetListItemOut } from '$lib/server/backendTypes';

/** Where the performance view gets a piece's file. The version is ignored by
 * the server; it makes the URL change with the file, so the copy saved for
 * offline use (`offline/setLists.ts`) can be trusted without asking. */
export function pieceFileUrl(item: Pick<SetListItemOut, 'piece_id' | 'version_id'>, kind: 'pdf' | 'file'): string {
	return `/piece/${item.piece_id}/${kind}?v=${encodeURIComponent(item.version_id ?? '')}`;
}

/** Whether there is anything to show for it. */
export function performable(item: Pick<SetListItemOut, 'has_pdf' | 'has_music'>): boolean {
	return item.has_pdf || item.has_music;
}
