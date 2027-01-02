import { normalizeJoinCode } from '$lib/joinCode';
import { proxyAnswer } from '$lib/server/blockAnswers';
import {
	backendCookieHeader,
	extractParticipantToken,
	readParticipantCookie,
	readSetCookie,
	setParticipantCookie
} from '$lib/server/participantSession';
import type { RequestHandler } from './$types';

/** A guest's answer to a custom page block, as this device's participant:
 * the same cookie threading as the carpool and responsibilities proxies. */
export const POST: RequestHandler = ({ request, params, cookies, fetch }) => {
	const cookie = backendCookieHeader(readParticipantCookie(cookies));
	return proxyAnswer(
		`/guest/${encodeURIComponent(normalizeJoinCode(params.code))}`,
		request,
		cookie ? { Cookie: cookie } : {},
		fetch,
		(res) => {
			const minted = extractParticipantToken(readSetCookie(res));
			if (minted) setParticipantCookie(cookies, minted);
		}
	);
};
