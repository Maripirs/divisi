import { createServer, type Server } from 'node:http';
import { zipSync, strToU8 } from 'fflate';

// A stand-in for the Cloud Run OMR worker (`omr-worker/`, see its README for
// the API), so `omr-flow.spec.ts` runs the real Backend job: the paged run,
// `clean_score` and the draft import. The Backend posts one single-page PDF
// per request (`page-NN.pdf`, from `app/omr/paged.py`'s split); this answers
// each with a canned Audiveris-shaped page as `.mxl`, after a delay so the
// track card has pages to count.
//
// Every page has two systems: Soprano and Alto, then one unlabelled staff
// that could be either voice. Part linking places that lone staff with low
// confidence, so the draft's "Check these systems first" list is not empty.
// `mode = 'fail'` answers 422 like an Audiveris crash, so every page fails
// and the job does too.

export const FAKE_WORKER_TOKEN = 'divisi-e2e';

export interface FakeOmrWorker {
	mode: 'ok' | 'fail';
	/** Upload names, in the order they came in. */
	readonly requests: string[];
	close(): Promise<void>;
}

const DIVISIONS = 4;

function note(pitch: string): string {
	const step = pitch[0];
	const octave = pitch.slice(1);
	return (
		`<note><pitch><step>${step}</step><octave>${octave}</octave></pitch>` +
		`<duration>${DIVISIONS}</duration><voice>1</voice><type>quarter</type>` +
		'<lyric number="1"><syllabic>single</syllabic><text>la</text></lyric></note>'
	);
}

const line = (pitches: string) => pitches.split(' ').map(note).join('');
const rest = `<note><rest measure="yes"/><duration>${DIVISIONS * 4}</duration><voice>1</voice></note>`;
const clef = '<clef><sign>G</sign><line>2</line></clef>';

/** Bodies per part, bar by bar; null where the part's staff isn't printed. */
const SYSTEMS: Record<string, (string | null)[]>[] = [
	{ P1: [line('C5 D5 E5 F5'), line('G5 F5 E5 D5')], P2: [line('F4 G4 A4 G4'), line('E4 F4 G4 A4')], P3: [null, null] },
	{ P1: [null], P2: [null], P3: [line('A4 B4 C5 B4')] }
];
const LABELS: Record<string, string> = { P1: 'SOPRANO', P2: 'ALTO', P3: '2' };

/** One page as raw Audiveris writes it: each system after the first starts
 * with `<print new-system>`, and `staff-details print-object` says whether
 * a part's staff is printed there (rests where it isn't). */
export function pageMusicXml(): string {
	const partList = Object.entries(LABELS)
		.map(
			([id, label]) =>
				`<score-part id="${id}"><part-name>${label}</part-name>` +
				`<score-instrument id="${id}-I1"><instrument-name>Voice</instrument-name></score-instrument></score-part>`
		)
		.join('');
	const parts = Object.keys(LABELS).map((id) => {
		let number = 0;
		const measures = SYSTEMS.flatMap((system, index) =>
			system[id].map((body, offset) => {
				number += 1;
				const head = offset === 0 && index > 0 ? '<print new-system="yes"/>' : '';
				let attributes = '';
				if (number === 1) attributes += `<divisions>${DIVISIONS}</divisions><time><beats>4</beats><beat-type>4</beat-type></time>${clef}`;
				if (offset === 0) attributes += `<staff-details print-object="${body ? 'yes' : 'no'}"/>`;
				return `<measure number="${number}">${head}<attributes>${attributes}</attributes>${body ?? rest}</measure>`;
			})
		);
		return `<part id="${id}">${measures.join('')}</part>`;
	});
	return (
		'<?xml version="1.0" encoding="UTF-8"?>' +
		'<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">' +
		`<score-partwise version="4.0"><part-list>${partList}</part-list>${parts.join('')}</score-partwise>`
	);
}

/** The page as `.mxl`, the compressed MusicXML Audiveris exports. */
function pageMxl(name: string): Uint8Array {
	const container =
		'<?xml version="1.0" encoding="UTF-8"?><container><rootfiles>' +
		`<rootfile full-path="${name}.xml" media-type="application/vnd.recordare.musicxml+xml"/>` +
		'</rootfiles></container>';
	return zipSync({
		mimetype: [strToU8('application/vnd.recordare.musicxml'), { level: 0 }],
		'META-INF/container.xml': strToU8(container),
		[`${name}.xml`]: strToU8(pageMusicXml())
	});
}

/** A tiny PDF of `pages` pages, each saying its number. */
export function makePdf(pages: number): Buffer {
	const objects: string[] = [];
	const pageIds = Array.from({ length: pages }, (_, i) => 4 + i * 2);
	objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
	objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`;
	objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
	pageIds.forEach((id, i) => {
		const text = `BT /F1 24 Tf 72 720 Td (Divisi e2e scan, page ${i + 1}) Tj ET`;
		objects[id] =
			'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
			`/Resources << /Font << /F1 3 0 R >> >> /Contents ${id + 1} 0 R >>`;
		objects[id + 1] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
	});
	let out = '%PDF-1.4\n';
	const offsets: number[] = [];
	for (let id = 1; id < objects.length; id++) {
		offsets[id] = out.length;
		out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
	}
	const xref = out.length;
	out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
	for (let id = 1; id < objects.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
	out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
}

/** Listens on `port` (all interfaces, so the docker Backend reaches it at
 * `host.docker.internal`). Answers `POST /transcribe` like the real worker. */
export function startFakeOmrWorker(port: number, pageDelayMs: number): Promise<FakeOmrWorker> {
	const requests: string[] = [];
	const worker = {
		mode: 'ok' as FakeOmrWorker['mode'],
		requests,
		close: () => new Promise<void>((resolve) => server.close(() => resolve()))
	};
	const json = (res: import('node:http').ServerResponse, status: number, body: object) => {
		res.writeHead(status, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify(body));
	};
	const server: Server = createServer((req, res) => {
		if (req.method === 'GET' && req.url === '/healthz') {
			res.end('ok');
			return;
		}
		if (req.method !== 'POST' || !req.url?.startsWith('/transcribe')) {
			json(res, 404, { error: 'not found' });
			return;
		}
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk));
		req.on('end', () => {
			if (req.headers['x-worker-token'] !== FAKE_WORKER_TOKEN) {
				json(res, 401, { error: 'missing or wrong X-Worker-Token' });
				return;
			}
			const name = /filename="([^"]+)"/.exec(Buffer.concat(chunks).toString('latin1'))?.[1];
			if (!name) {
				json(res, 400, { error: 'missing file' });
				return;
			}
			requests.push(name);
			setTimeout(() => {
				if (worker.mode === 'fail') {
					json(res, 422, { error: 'Audiveris exported nothing', log_tail: 'fake worker in fail mode' });
					return;
				}
				const stem = name.replace(/\.[^.]+$/, '');
				res.writeHead(200, {
					'Content-Type': 'application/vnd.recordare.musicxml',
					'X-Omr-Movements': '1',
					'X-Omr-Seconds': String(pageDelayMs / 1000)
				});
				res.end(Buffer.from(pageMxl(stem)));
			}, pageDelayMs);
		});
	});
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(port, () => resolve(worker));
	});
}
