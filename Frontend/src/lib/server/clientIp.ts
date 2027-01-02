/** Header names the Backend reads in `app/core/rate_limit.py`. */
export const CLIENT_IP_HEADER = 'x-divisi-client-ip';
export const CLIENT_IP_SECRET_HEADER = 'x-divisi-client-ip-secret';

/** Adds the visitor's address to a request headed for the Backend, so its
 * rate limits count each visitor and not this server. The secret proves the
 * address came from here. Any other destination gets the request unchanged:
 * neither the address nor the secret may leave for a third party. */
export function withClientIp(
	request: Request,
	opts: { backendUrl: string; secret: string | undefined; getClientAddress: () => string }
): Request {
	if (!opts.secret || new URL(request.url).origin !== new URL(opts.backendUrl).origin) return request;
	const headers = new Headers(request.headers);
	headers.set(CLIENT_IP_HEADER, opts.getClientAddress());
	headers.set(CLIENT_IP_SECRET_HEADER, opts.secret);
	return new Request(request, { headers });
}
