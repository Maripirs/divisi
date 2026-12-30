import { describe, expect, it } from 'vitest';
import type { OmrJobListItem } from '$lib/server/backendTypes';
import { ALERT_MAX_AGE_MS, alertJobs, canStartJob, isActive, jobProgress, settled } from './jobState';

const NOW = Date.parse('2026-12-30T12:00:00Z');

function row(over: Partial<OmrJobListItem>): OmrJobListItem {
	return {
		id: 'j1',
		status: 'done',
		error_message: null,
		piece_id: 'p1',
		piece_title: 'Lacrymosa',
		group_id: 'g1',
		pending_generated_version_id: 'v2',
		needs_review: false,
		pages_done: null,
		pages_total: null,
		created_at: '2026-12-30T11:00:00Z',
		updated_at: '2026-12-30T11:30:00Z',
		...over
	};
}

describe('jobProgress', () => {
	const base = { error_message: null, pages_done: null, pages_total: null };

	it('is queued while pending', () => {
		expect(jobProgress({ ...base, status: 'pending' })).toEqual({ kind: 'queued' });
	});

	it('reads the page after the last finished one', () => {
		expect(jobProgress({ ...base, status: 'running', pages_done: 0, pages_total: 4 })).toEqual({
			kind: 'reading',
			page: 1,
			total: 4
		});
		expect(jobProgress({ ...base, status: 'running', pages_done: 3, pages_total: 4 })).toEqual({
			kind: 'reading',
			page: 4,
			total: 4
		});
	});

	it('is finishing once every page is in', () => {
		expect(jobProgress({ ...base, status: 'running', pages_done: 4, pages_total: 4 })).toEqual({ kind: 'finishing' });
	});

	it('is working with no page count', () => {
		expect(jobProgress({ ...base, status: 'running' })).toEqual({ kind: 'working' });
		expect(jobProgress({ ...base, status: 'running', pages_done: 0, pages_total: 0 })).toEqual({ kind: 'working' });
	});

	it('carries the error of a failed job', () => {
		expect(jobProgress({ ...base, status: 'failed', error_message: 'worker down' })).toEqual({
			kind: 'failed',
			error: 'worker down'
		});
		expect(jobProgress({ ...base, status: 'done', pages_done: 4, pages_total: 4 })).toEqual({ kind: 'done' });
	});
});

describe('settled', () => {
	it('fires only on a move from active to final', () => {
		expect(settled('running', 'done')).toBe(true);
		expect(settled('pending', 'failed')).toBe(true);
		expect(settled('pending', 'running')).toBe(false);
		expect(settled('done', 'done')).toBe(false);
		expect(settled(undefined, 'done')).toBe(false);
	});

	it('treats pending and running as active', () => {
		expect(isActive('pending')).toBe(true);
		expect(isActive('running')).toBe(true);
		expect(isActive('done')).toBe(false);
		expect(isActive('failed')).toBe(false);
	});
});

describe('canStartJob', () => {
	it('allows a fresh track, a failed job and a finished one with no draft', () => {
		expect(canStartJob({ latest_omr_job: null, pending_generated_version_id: null })).toBe(true);
		expect(canStartJob({ latest_omr_job: { status: 'failed' }, pending_generated_version_id: null })).toBe(true);
		expect(canStartJob({ latest_omr_job: { status: 'done' }, pending_generated_version_id: null })).toBe(true);
	});

	it('blocks while a job runs or a draft waits', () => {
		expect(canStartJob({ latest_omr_job: { status: 'running' }, pending_generated_version_id: null })).toBe(false);
		expect(canStartJob({ latest_omr_job: { status: 'pending' }, pending_generated_version_id: null })).toBe(false);
		expect(canStartJob({ latest_omr_job: { status: 'done' }, pending_generated_version_id: 'v2' })).toBe(false);
		expect(canStartJob({ latest_omr_job: null, pending_generated_version_id: 'v2' })).toBe(false);
	});
});

describe('alertJobs', () => {
	it('shows a done job with a waiting draft and any failed job', () => {
		const jobs = [
			row({ id: 'a', piece_id: 'pa' }),
			row({ id: 'b', piece_id: 'pb', status: 'failed', pending_generated_version_id: null }),
			row({ id: 'c', piece_id: 'pc', pending_generated_version_id: null }),
			row({ id: 'd', piece_id: 'pd', status: 'running' })
		];
		expect(alertJobs(jobs, [], NOW).map((j) => j.id)).toEqual(['a', 'b']);
	});

	it("counts only each piece's newest job", () => {
		const jobs = [
			row({ id: 'retry', status: 'running', piece_id: 'p1' }),
			row({ id: 'first', status: 'failed', piece_id: 'p1' }),
			row({ id: 'other', status: 'failed', piece_id: 'p2' }),
			row({ id: 'loose', status: 'failed', piece_id: null })
		];
		expect(alertJobs(jobs, [], NOW).map((j) => j.id)).toEqual(['other', 'loose']);
	});

	it('hides dismissed and old jobs', () => {
		const old = new Date(NOW - ALERT_MAX_AGE_MS - 1000).toISOString();
		const jobs = [
			row({ id: 'a', piece_id: 'pa' }),
			row({ id: 'b', piece_id: 'pb', updated_at: old }),
			row({ id: 'c', piece_id: 'pc', status: 'failed' })
		];
		expect(alertJobs(jobs, ['a'], NOW).map((j) => j.id)).toEqual(['c']);
	});
});
