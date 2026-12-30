/** The OMR job's cleanup report (`GET /omr/jobs/{id}/cleanup-report`, built
 * by `Backend/app/omr/cleanup.py`), boiled down to what Review & edit
 * shows: whether the cleanup ran, and the systems part linking placed with
 * low confidence, in score order. Pure, so it unit-tests on plain JSON. */

/** One system `link_parts` could have mapped onto the voices another way
 * at almost the same cost (`LinkReport.uncertain`). `firstBar` / `lastBar`
 * are the printed bar numbers when the labels are numeric, else null (the
 * list still shows the label, it just can't jump). */
export interface LowConfidenceSystem {
	/** 1-based, as the report numbers it. */
	system: number;
	firstLabel: string;
	lastLabel: string;
	firstBar: number | null;
	lastBar: number | null;
	staves: number;
	lanes: number;
}

export interface CleanupSummary {
	ok: boolean;
	error: string | null;
	systems: LowConfidenceSystem[];
}

/** A measure label's leading bar number ("12", "12a"), or null ("X1"). */
export function barFromLabel(label: string): number | null {
	const match = /^\s*(\d+)/.exec(label);
	return match ? Number(match[1]) : null;
}

function asCount(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function asLabel(value: unknown): string {
	if (typeof value === 'string') return value.trim();
	if (typeof value === 'number' && Number.isFinite(value)) return String(value);
	return '';
}

/** The summary of a raw report, or null when it isn't one. Malformed rows
 * are skipped, not fatal: the report is a review aid. */
export function parseCleanupReport(raw: unknown): CleanupSummary | null {
	if (!raw || typeof raw !== 'object') return null;
	const report = raw as Record<string, unknown>;
	if (typeof report.ok !== 'boolean') return null;
	const rows = Array.isArray(report.low_confidence_systems) ? report.low_confidence_systems : [];
	const systems: LowConfidenceSystem[] = [];
	for (const row of rows) {
		if (!row || typeof row !== 'object') continue;
		const r = row as Record<string, unknown>;
		const system = asCount(r.system);
		const firstLabel = asLabel(r.first_measure);
		const lastLabel = asLabel(r.last_measure) || firstLabel;
		if (system < 1 || !firstLabel) continue;
		const firstBar = barFromLabel(firstLabel);
		const lastBar = barFromLabel(lastLabel);
		systems.push({
			system,
			firstLabel,
			lastLabel,
			firstBar,
			lastBar: firstBar !== null && lastBar !== null && lastBar >= firstBar ? lastBar : firstBar,
			staves: asCount(r.staves),
			lanes: asCount(r.lanes)
		});
	}
	systems.sort((a, b) => a.system - b.system);
	return {
		ok: report.ok,
		error: typeof report.error === 'string' && report.error ? report.error : null,
		systems
	};
}
