import type { ParamMatcher } from '@sveltejs/kit';
import { APP_TOP_LEVEL_SEGMENTS, isNicknameShaped } from '$lib/cleanUrls';

/** `src/routes/[nickname=nickname]`: only a nickname-shaped first segment
 * reaches the clean URL gate routes. Literal routes (`/home`, `/login`,
 * ...) already outrank a param route in SvelteKit's matching; the
 * top-level check is belt and braces so `/es` or a static directory name
 * can never land on a gate. */
export const match: ParamMatcher = (param) =>
	isNicknameShaped(param) && !APP_TOP_LEVEL_SEGMENTS.has(param.toLowerCase());
