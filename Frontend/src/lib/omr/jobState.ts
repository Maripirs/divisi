/** Pure rules behind the OMR job store (`$lib/stores/omrJobs.svelte.ts`):
 * what a job's progress line says, which finished jobs the header alert
 * shows, and when a track may start another job. No Svelte or fetch here,
 * so it unit-tests on plain data. */
import type { OmrJobListItem, OmrJobStatus } from '$lib/server/backendTypes';

/** The fields every job shape carries: `GET /omr/jobs` rows, `GET
 * /omr/jobs/{id}` and a library entry's `latest_omr_job`. */
export interface OmrJobSnapshot {
	id: string;
	status: OmrJobStatus;
	error_message: string | null;
	needs_review: boolean | null;
	pages_done: number | null;
	pages_total: number | null;
}

export type OmrProgress =
	| { kind: 'queued' }
	| { kind: 'reading'; page: number; total: number }
	| { kind: 'finishing' }
	| { kind: 'working' }
	| { kind: 'done' }
	| { kind: 'failed'; error: string | null };

/** The Backend's `LIMIT_MESSAGE` (`app/omr/quota.py`): a job the monthly
 * page cap stopped mid-run fails with exactly this text, so the track card
 * can show its translation instead. Keep the two in step. */
export const MONTHLY_LIMIT_ERROR = 'Monthly score-reading limit reached. It resets on the 1st.';

export function isActive(status: OmrJobStatus): boolean {
	return status === 'pending' || status === 'running';
}

/** What the track card says about a job. `pages_done` counts finished
 * pages, so the page being read is the next one; once every page is in,
 * the job is linking parts and saving the draft. A run with no page count
 * (a single-page PDF, or before the split) just says it is working. */
export function jobProgress(job: Pick<OmrJobSnapshot, 'status' | 'pages_done' | 'pages_total' | 'error_message'>): OmrProgress {
	if (job.status === 'done') return { kind: 'done' };
	if (job.status === 'failed') return { kind: 'failed', error: job.error_message };
	if (job.status === 'pending') return { kind: 'queued' };
	const total = job.pages_total ?? 0;
	if (total <= 0) return { kind: 'working' };
	const done = Math.max(0, job.pages_done ?? 0);
	if (done >= total) return { kind: 'finishing' };
	return { kind: 'reading', page: done + 1, total };
}

/** True when a poll moved a job from running to a final state: the moment
 * the Tracks tab reloads to pick up the new draft and the header alert
 * refetches the job list. */
export function settled(prev: OmrJobStatus | undefined, next: OmrJobStatus): boolean {
	return prev !== undefined && isActive(prev) && !isActive(next);
}

/** A track can start a job only with no job in flight and no draft waiting
 * (OMR, lyrics or AI edit share the one working-draft slot). */
export function canStartJob(track: {
	latest_omr_job: Pick<OmrJobSnapshot, 'status'> | null;
	pending_generated_version_id: string | null;
}): boolean {
	if (track.pending_generated_version_id) return false;
	return !(track.latest_omr_job && isActive(track.latest_omr_job.status));
}

/** Jobs older than this never raise the header alert: it is for "the job
 * you just started is done", not a backlog of old runs. */
export const ALERT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The finished jobs the header alert shows, from the newest-first job
 * list. Only a piece's newest job counts (a retry supersedes the failure
 * before it). A done job counts only while its draft is still waiting
 * (approving or discarding it in Review & edit clears the alert on the
 * next fetch); a failed job counts until dismissed. */
export function alertJobs(jobs: OmrJobListItem[], seen: readonly string[], now: number): OmrJobListItem[] {
	const pieces = new Set<string>();
	return jobs.filter((j) => {
		if (j.piece_id !== null) {
			if (pieces.has(j.piece_id)) return false;
			pieces.add(j.piece_id);
		}
		if (seen.includes(j.id)) return false;
		if (now - Date.parse(j.updated_at) > ALERT_MAX_AGE_MS) return false;
		if (j.status === 'failed') return true;
		return j.status === 'done' && j.pending_generated_version_id !== null;
	});
}
