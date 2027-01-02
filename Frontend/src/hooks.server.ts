import { sequence } from '@sveltejs/kit/hooks';
import type { Handle, HandleFetch } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { PUBLIC_API_BASE_URL } from '$env/static/public';
import { paraglideMiddleware } from '$lib/paraglide/server';
import { getTextDirection } from '$lib/paraglide/runtime';
import { withClientIp } from '$lib/server/clientIp';
import { SESSION_COOKIE } from '$lib/server/session';
import { DEMO_PREVIEW_COOKIE } from '$lib/server/demoPreviewSession';

/** Populates `event.locals.token` from the session cookie for every
 * request, so `+page.server.ts`/`+layout.server.ts load`s and form
 * `actions` don't each need to read the cookie themselves. Does no network
 * I/O itself — resolving the token to an actual user happens once, in the
 * root `+layout.server.ts`.
 *
 * F24: also reads the demo "Preview Admin" marker cookie (Backend B20)
 * into `event.locals.demoPreviewJoinCode`, alongside the session token it
 * always rides with (same "read once here, thread down" shape). */
const authHandle: Handle = async ({ event, resolve }) => {
	event.locals.token = event.cookies.get(SESSION_COOKIE) ?? null;
	event.locals.demoPreviewJoinCode = event.cookies.get(DEMO_PREVIEW_COOKIE) ?? null;
	return resolve(event);
};

/** i18n: detects the request's locale (from the `/es` URL prefix — see
 * `src/hooks.ts`'s `reroute` — falling back to a cookie, then the base
 * locale) and stamps `%lang%`/`%dir%` into `app.html` so the rendered page
 * always has the right `<html lang>` attribute, not just translated text. */
const paraglideHandle: Handle = ({ event, resolve }) =>
	paraglideMiddleware(event.request, ({ request: localizedRequest, locale }) => {
		event.request = localizedRequest;
		return resolve(event, {
			transformPageChunk: ({ html }) => html.replace('%lang%', locale).replace('%dir%', getTextDirection(locale))
		});
	});

export const handle: Handle = sequence(paraglideHandle, authHandle);

/** Every Backend call made with SvelteKit's `fetch` passes through here; one
 * made with the global `fetch` would not, and would be rate limited as this
 * server instead of as the visitor. */
export const handleFetch: HandleFetch = ({ event, request, fetch }) =>
	fetch(
		withClientIp(request, {
			backendUrl: PUBLIC_API_BASE_URL,
			secret: env.CLIENT_IP_SECRET,
			getClientAddress: event.getClientAddress
		})
	);
