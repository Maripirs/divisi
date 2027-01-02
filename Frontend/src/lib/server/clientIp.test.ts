import { describe, expect, it } from 'vitest';
import { CLIENT_IP_HEADER, CLIENT_IP_SECRET_HEADER, withClientIp } from './clientIp';

const opts = { backendUrl: 'https://api.example.com', secret: 's3cret', getClientAddress: () => '203.0.113.1' };

describe('withClientIp', () => {
	it('adds the address and secret to a Backend call, keeping the rest', async () => {
		const sent = withClientIp(
			new Request('https://api.example.com/auth/login', {
				method: 'POST',
				headers: { Authorization: 'Bearer t' },
				body: 'hello'
			}),
			opts
		);
		expect(sent.headers.get(CLIENT_IP_HEADER)).toBe('203.0.113.1');
		expect(sent.headers.get(CLIENT_IP_SECRET_HEADER)).toBe('s3cret');
		expect(sent.headers.get('Authorization')).toBe('Bearer t');
		expect(sent.method).toBe('POST');
		expect(await sent.text()).toBe('hello');
	});

	it.each(['https://other.example.com/x', 'https://api.example.com.evil.test/x'])('leaves %s alone', (url) => {
		const request = new Request(url);
		expect(withClientIp(request, opts)).toBe(request);
	});

	it('does nothing without a secret', () => {
		const request = new Request('https://api.example.com/x');
		expect(withClientIp(request, { ...opts, secret: undefined })).toBe(request);
	});
});
