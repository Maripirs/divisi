import { invalidateAll } from '$app/navigation';
import { m } from '$lib/paraglide/messages';
import type { SubmitFunction } from '@sveltejs/kit';
import { answersAtStake, refusalText } from './answers';

/** `use:enhance` for every write on a custom page. Unlike the default, a
 * failure never leaves the page: whatever was typed stays, with the reason.
 * `refreshOnFailure` also loads the latest version, for writes that fail
 * because someone else changed the page and have no typing to lose.
 * `atStake` is called instead of `error` when the write would delete people's
 * answers and the admin hasn't agreed to that many: show the number, and
 * send it as `removeResponses` if they go on. */
export function pageWrite(options: {
	busy: (value: boolean) => void;
	error: (message: string | null) => void;
	done?: () => void | Promise<void>;
	refreshOnFailure?: boolean;
	atStake?: (count: number) => void;
}): SubmitFunction {
	return () => {
		options.busy(true);
		options.error(null);
		return async ({ result, update }) => {
			if (result.type === 'success') {
				await update({ reset: false });
				options.busy(false);
				await options.done?.();
				return;
			}
			options.busy(false);
			const error = result.type === 'failure' && typeof result.data?.error === 'string' ? result.data.error : null;
			const count = error && answersAtStake(error);
			if (count && options.atStake) options.atStake(count);
			else options.error(error ? refusalText(error) : m.errors_could_not_reach_server());
			if (options.refreshOnFailure) await invalidateAll();
		};
	};
}
