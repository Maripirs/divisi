<script lang="ts">
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import { invalidateAll, goto } from '$app/navigation';
	import { settingsDrawer } from '$lib/stores/settingsDrawer.svelte';
	import { demoPreviewGuest, shouldShowAdminPreview } from '$lib/demoPreview';
	import { localProfile, ensureLocalId, setDisplayName } from '$lib/localProfile';
	import { themeMode, setThemeMode, THEME_MODES, type ThemeMode } from '$lib/theme';
	import { chooseDefaultVoicePart, playerDefaults, setPlayerDefaults, VIEW_MODES, type PlayerDefaults, type ViewMode } from '$lib/playerDefaults';
	import { VOICE_PARTS as PLAYER_VOICE_PARTS, type DisplayMode, type MixMode, type VoicePart } from '$lib/midi/types';
	import { DEFAULT_SETTINGS } from '$lib/fixtures/appData';
	import { audioDiagnostics, resolveDirectOutput, setAudioDiagnostics } from '$lib/audio/audioDiagnostics';
	import { advancedOpen, resetAdvancedSettings, setAdvancedOpen } from '$lib/advancedSettings';
	import { SING_TIMING_VISIBLE } from '$lib/features';
	import {
		PLAYHEAD_MS,
		resolveCalibration,
		setSingCalibration,
		singCalibration,
		TIMING_MS
	} from '$lib/practice/game/singSettings';
	// Mounted once in the root layout, so it can be opened from any page
	// (including one that doesn't otherwise import this) — imported here
	// directly rather than relying on the current page to have brought it in.
	import '$lib/styles/shell.css';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import { authHref } from '$lib/authLinks';
	import { deLocalizeHref, getLocale, localizeHref, locales, type Locale } from '$lib/paraglide/runtime';
	import DrawerShell from '$lib/components/ui/DrawerShell.svelte';
	import DrawerSection from '$lib/components/ui/DrawerSection.svelte';
	import DrawerLink from '$lib/components/ui/DrawerLink.svelte';
	import Disclosure from '$lib/components/ui/Disclosure.svelte';
	import Segmented from '$lib/components/ui/Segmented.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import ToggleRow from '$lib/components/ui/ToggleRow.svelte';

	// Same account-wide screen `/settings` used to be as its own page — now a
	// slide-in drawer over whatever page it was opened from (triggered by
	// `AppHeader`'s gear icon everywhere), so closing it just removes the
	// overlay instead of navigating anywhere. See `settingsDrawer.svelte.ts`
	// for why the open/closed state lives in its own module rather than a
	// prop passed down from each route.

	function close() {
		settingsDrawer.open = false;
	}

	const user = $derived(page.data.user as { name: string; email: string; is_superadmin?: boolean } | null | undefined);

	const VOICE_PART_LABELS: Record<VoicePart, () => string> = {
		soprano: m.voice_soprano,
		alto: m.voice_alto,
		tenor: m.voice_tenor,
		bass: m.voice_bass
	};
	const DISPLAY_MODE_LABELS: Record<Exclude<DisplayMode, 'custom'>, () => string> = {
		flat: m.display_mode_everyone,
		highlighted: m.display_mode_highlighted,
		solo: m.display_mode_solo
	};
	const DEFAULT_DISPLAY_MODES = Object.keys(DISPLAY_MODE_LABELS) as Array<keyof typeof DISPLAY_MODE_LABELS>;
	const VIEW_MODE_LABELS: Record<ViewMode, () => string> = {
		player: m.settings_view_score,
		pdf: m.settings_view_pdf
	};
	const MIX_MODE_LABELS: Record<Exclude<MixMode, 'custom'>, () => string> = {
		everyone: m.mix_mode_everyone,
		minusMe: m.mix_mode_minus_me,
		mostlyMe: m.mix_mode_mostly_me
	};
	// Same order as Practice Setup's Mix: from the most of everyone to the
	// least. Defaults have no Custom.
	const DEFAULT_MIX_MODES: Array<keyof typeof MIX_MODE_LABELS> = ['everyone', 'mostlyMe', 'minusMe'];
	const THEME_MODE_LABELS: Record<ThemeMode, () => string> = {
		system: m.settings_theme_system,
		light: m.settings_theme_light,
		dark: m.settings_theme_dark,
		classic: m.settings_theme_classic
	};

	const themeOptions = $derived(THEME_MODES.map((mode) => ({ value: mode, label: THEME_MODE_LABELS[mode]() })));
	const mixOptions = $derived(DEFAULT_MIX_MODES.map((mode) => ({ value: mode, label: MIX_MODE_LABELS[mode]() })));
	const displayOptions = $derived(
		DEFAULT_DISPLAY_MODES.map((mode) => ({ value: mode, label: DISPLAY_MODE_LABELS[mode]() }))
	);
	const viewOptions = $derived(VIEW_MODES.map((mode) => ({ value: mode, label: VIEW_MODE_LABELS[mode]() })));

	const DESK_OPTIONS = [1, 2, 3, 4];
	const DESK_LABELS: Record<number, () => string> = {
		1: m.desk_1st,
		2: m.desk_2nd,
		3: m.desk_3rd,
		4: m.desk_4th
	};

	function updatePlayerDefaults(next: Partial<PlayerDefaults>) {
		setPlayerDefaults({ ...$playerDefaults, ...next });
	}

	let keepScreenAwake = $state(DEFAULT_SETTINGS.keepScreenAwake);
	let countIn = $state(DEFAULT_SETTINGS.countIn);

	// Advanced: per-device calibration and audio options, for everyone
	// (`$lib/advancedSettings.ts`). The route and buffer apply to the next
	// player built; the Visual delay's default follows that same route.
	let showAdvanced = $state(advancedOpen());
	const nextDirectOutput = $derived(resolveDirectOutput($audioDiagnostics));
	const calibration = $derived(resolveCalibration($singCalibration, nextDirectOutput));
	type AudioRoute = 'auto' | 'direct' | 'bridge';
	const audioRoute = $derived<AudioRoute>(
		$audioDiagnostics.directOutput === null ? 'auto' : $audioDiagnostics.directOutput ? 'direct' : 'bridge'
	);
	const routeOptions = $derived([
		{ value: 'auto' as const, label: m.settings_audio_route_auto() },
		{ value: 'direct' as const, label: m.settings_audio_route_direct() },
		{ value: 'bridge' as const, label: m.settings_audio_route_media() }
	]);
	function setAudioRoute(route: AudioRoute) {
		setAudioDiagnostics({ ...$audioDiagnostics, directOutput: route === 'auto' ? null : route === 'direct' });
	}

	// Account section: "Edit name" click-to-edit, same inline-form pattern
	// as a group's member-title editor (`groups/[id]/+page.svelte`). Posts
	// to `/settings`'s actions rather than this route's own — this drawer
	// is mounted once in the root layout and can be open over any page, so
	// there's no local `+page.server.ts` for it to target.
	let editingName = $state(false);
	let nameDraft = $state('');
	let savingName = $state(false);
	let nameError = $state<string | null>(null);

	// Guest-state Account section: same click-to-edit pattern as "Edit
	// name" above, but for the local profile's `displayName` (F26) rather
	// than a real account. Posts to the settings route's `updateGuestName`
	// action, which best-effort syncs the name onto this device's
	// server-side participant row (if one has been minted yet) while
	// `setDisplayName` always updates the local store regardless.
	let editingGuestName = $state(false);
	let guestNameDraft = $state('');
	let savingGuestName = $state(false);
	let guestNameError = $state<string | null>(null);

	// Account section: "Change password" click-to-edit, same pattern as
	// "Edit name" above — requires the current password (see the Backend's
	// `change_password` route), distinct from `/forgot-password`'s
	// token-based flow for someone who's locked out entirely.
	let changingPassword = $state(false);
	let currentPasswordDraft = $state('');
	let newPasswordDraft = $state('');
	let confirmNewPasswordDraft = $state('');
	let savingPassword = $state(false);
	let passwordError = $state<string | null>(null);
	let passwordChanged = $state(false);
	const passwordMismatch = $derived(
		newPasswordDraft.length > 0 && confirmNewPasswordDraft.length > 0 && newPasswordDraft !== confirmNewPasswordDraft
	);

	// F24 "Preview Admin": a read-only demo-admin session for the one guest
	// group the Backend flags as the public demo (`$lib/demoPreview.ts`,
	// fed by `GuestGroupOut.admin_preview_available` via B20). Posting to
	// the proxy route sets the session + marker cookies; on success we
	// navigate straight into the real `/groups/{id}` admin view.
	const showAdminPreview = $derived(shouldShowAdminPreview($demoPreviewGuest));
	let startingAdminPreview = $state(false);
	let adminPreviewError = $state<string | null>(null);

	async function startAdminPreview() {
		const guestState = $demoPreviewGuest;
		if (!guestState) return;
		startingAdminPreview = true;
		adminPreviewError = null;
		try {
			const res = await fetch(`/join/${guestState.joinCode}/admin-preview`, { method: 'POST' });
			const body = (await res.json()) as
				| { ok: true; groupId: string }
				| { ok: false; error: 'not-found' | 'server' };
			if (body.ok) {
				close();
				// The proxy route above set the session + marker cookies via a
				// plain `fetch`, outside SvelteKit's own invalidation tracking,
				// so the root layout's server load (which reads them) would
				// otherwise keep serving its stale pre-preview result — hence
				// the explicit `invalidateAll: true` below.
				await goto(lh(`/groups/${body.groupId}`), { invalidateAll: true });
			} else {
				adminPreviewError = m.demo_preview_failed();
			}
		} catch {
			adminPreviewError = m.demo_preview_failed();
		} finally {
			startingAdminPreview = false;
		}
	}

	// Account section: "Delete account" click-to-confirm, same pattern as a
	// group's "Leave group".
	let confirmingDelete = $state(false);
	let deletingAccount = $state(false);
	let deleteError = $state<string | null>(null);

	// Each language named in itself (as `LanguageSwitcher` on the welcome
	// page), so it reads to its own speakers whatever the page is in. A
	// switch is a full load of the same page under the other locale's URL,
	// the welcome page's way too.
	const LANGUAGE_LABELS: Record<Locale, string> = { en: 'English', es: 'Español' };
	const languageOptions = locales.map((locale) => ({ value: locale, label: LANGUAGE_LABELS[locale] }));

	function setLanguage(locale: Locale): void {
		if (locale === getLocale()) return;
		window.location.href = localizeHref(page.url.pathname + page.url.search, { locale });
	}
</script>

{#if settingsDrawer.open}
	<DrawerShell title={m.settings_title()} closeLabel={m.settings_close()} onclose={close}>
		<DrawerSection title={m.settings_account()}>
			<div class="account-rows">
				{#if user}
					{#if editingName}
						<form
							method="POST"
							action="/settings?/updateName"
							class="inline-edit-row"
							use:enhance={() => {
								savingName = true;
								nameError = null;
								return async ({ result }) => {
									savingName = false;
									if (result.type === 'failure') {
										nameError = (result.data as { error?: string } | undefined)?.error ?? m.drawer_could_not_update_name();
										return;
									}
									if (result.type === 'success') {
										editingName = false;
										await invalidateAll();
									}
								};
							}}
						>
							<input name="name" bind:value={nameDraft} required />
							<button type="submit" class="btn btn-outline" disabled={savingName}>
								{savingName ? m.reset_password_saving() : m.action_save()}
							</button>
							<button type="button" class="text-link" onclick={() => (editingName = false)} disabled={savingName}>
								{m.action_cancel()}
							</button>
						</form>
						{#if nameError}<p class="error">{nameError}</p>{/if}
					{:else}
						<div class="list-row">
							<span>{m.login_name()}</span>
							<span class="value-with-action">
								<span class="dim">{user.name}</span>
								<button
									type="button"
									class="text-link"
									onclick={() => {
										nameDraft = user.name;
										editingName = true;
									}}
								>
									{m.drawer_edit()}
								</button>
							</span>
						</div>
					{/if}
					<div class="list-row"><span>{m.login_email()}</span><span class="dim">{user.email}</span></div>

					{#if changingPassword}
						<form
							method="POST"
							action="/settings?/changePassword"
							class="inline-edit-row"
							use:enhance={() => {
								savingPassword = true;
								passwordError = null;
								return async ({ result, update }) => {
									savingPassword = false;
									if (result.type === 'failure') {
										passwordError =
											(result.data as { error?: string } | undefined)?.error ?? m.drawer_could_not_change_password();
										return;
									}
									if (result.type === 'success') {
										changingPassword = false;
										currentPasswordDraft = '';
										newPasswordDraft = '';
										confirmNewPasswordDraft = '';
										passwordChanged = true;
										// This form doesn't stay visible after success (it
										// collapses back to the summary row above), so the
										// native `form.reset()` SvelteKit's default `update()`
										// runs here is harmless, unlike the group page's
										// page-visibility toggles, nothing here needs to
										// survive it.
										await update();
									}
								};
							}}
						>
							<label class="field">
								<span>{m.drawer_current_password()}</span>
								<input type="password" name="currentPassword" bind:value={currentPasswordDraft} required autocomplete="current-password" />
							</label>
							<label class="field">
								<span>{m.reset_password_new_password()}</span>
								<input type="password" name="newPassword" bind:value={newPasswordDraft} required minlength="8" autocomplete="new-password" />
							</label>
							<label class="field">
								<span>{m.reset_password_confirm_new_password()}</span>
								<input type="password" bind:value={confirmNewPasswordDraft} required minlength="8" autocomplete="new-password" />
							</label>
							{#if passwordMismatch}<p class="error">{m.login_passwords_dont_match()}</p>{/if}
							{#if passwordError}<p class="error">{passwordError}</p>{/if}
							<div class="btn-row">
								<button
									type="button"
									class="text-link"
									onclick={() => {
										changingPassword = false;
										currentPasswordDraft = '';
										newPasswordDraft = '';
										confirmNewPasswordDraft = '';
										passwordError = null;
									}}
									disabled={savingPassword}
								>
									{m.action_cancel()}
								</button>
								<button
									type="submit"
									class="btn btn-outline"
									disabled={savingPassword || passwordMismatch || newPasswordDraft.length < 8}
								>
									{savingPassword ? m.reset_password_saving() : m.action_save()}
								</button>
							</div>
						</form>
					{:else}
						<div class="list-row">
							<span>{m.login_password()}</span>
							<span class="value-with-action">
								{#if passwordChanged}<span class="dim">{m.drawer_changed()}</span>{/if}
								<button
									type="button"
									class="text-link"
									onclick={() => {
										passwordChanged = false;
										changingPassword = true;
									}}
								>
									{m.drawer_change()}
								</button>
							</span>
						</div>
					{/if}
				{:else}
					<!-- B21: no PIN "Save across devices" any more. This device's
					     guest identity (name + local signups) just stays local;
					     joining the same group again elsewhere with the same name
					     offers to reconnect it (see the join page's "is this
					     you?" step). A real cross-device account is a separate,
					     ordinary registration below, unrelated to this device's
					     guest row. -->
					{#if editingGuestName}
						<form
							method="POST"
							action="/settings?/updateGuestName"
							class="inline-edit-row"
							use:enhance={() => {
								savingGuestName = true;
								guestNameError = null;
								return async ({ result }) => {
									savingGuestName = false;
									if (result.type === 'failure') {
										guestNameError =
											(result.data as { error?: string } | undefined)?.error ?? m.drawer_could_not_update_name();
										return;
									}
									if (result.type === 'success') {
										setDisplayName(guestNameDraft.trim());
										editingGuestName = false;
										await invalidateAll();
									}
								};
							}}
						>
							<input type="hidden" name="localId" value={ensureLocalId()} />
							<input name="name" bind:value={guestNameDraft} required />
							<button type="submit" class="btn btn-outline" disabled={savingGuestName}>
								{savingGuestName ? m.reset_password_saving() : m.action_save()}
							</button>
							<button
								type="button"
								class="text-link"
								onclick={() => (editingGuestName = false)}
								disabled={savingGuestName}
							>
								{m.action_cancel()}
							</button>
						</form>
						{#if guestNameError}<p class="error">{guestNameError}</p>{/if}
					{:else}
						<div class="list-row">
							<span>{m.login_name()}</span>
							<span class="value-with-action">
								<span class="dim">{$localProfile.displayName || m.settings_guest_name_not_set()}</span>
								<button
									type="button"
									class="text-link"
									onclick={() => {
										guestNameDraft = $localProfile.displayName;
										editingGuestName = true;
									}}
								>
									{m.drawer_edit()}
								</button>
							</span>
						</div>
					{/if}
					<p class="card-meta">{m.settings_guest_local_note()}</p>
					<div class="btn-row">
						<a class="btn btn-outline" href={lh(authHref('register', page.url.pathname + page.url.search))} onclick={close}>{m.settings_create_account()}</a>
						<a class="btn btn-outline" href={lh(authHref('login', page.url.pathname + page.url.search))} onclick={close}>{m.login_title()}</a>
					</div>

					{#if showAdminPreview}
						<!-- F24: distinct from the guest note above. This is about
						     seeing the conductor's view, not attaching a real
						     identity to this device. -->
						<div class="admin-preview-block">
							<p class="card-meta">{m.demo_preview_explainer()}</p>
							{#if adminPreviewError}<p class="error">{adminPreviewError}</p>{/if}
							<button
								type="button"
								class="btn btn-outline btn-block"
								onclick={startAdminPreview}
								disabled={startingAdminPreview}
							>
								{startingAdminPreview ? m.demo_preview_starting() : m.demo_preview_button()}
							</button>
						</div>
					{/if}
				{/if}
			</div>
		</DrawerSection>

		<DrawerSection title={m.settings_theme()}>
			<Segmented label={m.settings_theme()} options={themeOptions} value={$themeMode} onchange={setThemeMode} />
		</DrawerSection>

		<DrawerSection title={m.settings_practice_defaults()}>
			<DrawerSection sub title={m.settings_voice()}>
				{#snippet control()}
					<Select
						label={m.settings_voice()}
						value={$playerDefaults.voicePartChosen ? $playerDefaults.voicePart : ''}
						onchange={(value) => chooseDefaultVoicePart($playerDefaults, value as VoicePart)}
					>
						<!-- Until the singer picks one, show that rather than the Soprano
						     fallback, which read as "this app is for sopranos". -->
						{#if !$playerDefaults.voicePartChosen}
							<option value="" disabled>{m.settings_voice_not_chosen()}</option>
						{/if}
						{#each PLAYER_VOICE_PARTS as part (part)}
							<option value={part}>{VOICE_PART_LABELS[part]()}</option>
						{/each}
					</Select>
				{/snippet}
				<div class="split-part">
					<span>{m.settings_split_part()}</span>
					<Select
						label={m.settings_split_part()}
						value={$playerDefaults.voiceDesk === null ? '' : String($playerDefaults.voiceDesk)}
						onchange={(value) => updatePlayerDefaults({ voiceDesk: value === '' ? null : Number(value) })}
					>
						<option value="">{m.settings_whole_section()}</option>
						{#each DESK_OPTIONS as desk (desk)}
							<option value={String(desk)}>{DESK_LABELS[desk]()}</option>
						{/each}
					</Select>
				</div>
			</DrawerSection>
			<DrawerSection sub title={m.settings_sound_mixing()}>
				<Segmented
					label={m.settings_sound_mixing()}
					options={mixOptions}
					value={$playerDefaults.mixMode}
					onchange={(mixMode) => updatePlayerDefaults({ mixMode })}
				/>
			</DrawerSection>
			<DrawerSection sub title={m.settings_display()}>
				<Segmented
					label={m.settings_display()}
					options={displayOptions}
					value={$playerDefaults.displayMode}
					onchange={(displayMode) => updatePlayerDefaults({ displayMode })}
				/>
			</DrawerSection>
			<DrawerSection sub title={m.settings_view()}>
				<Segmented
					label={m.settings_view()}
					options={viewOptions}
					value={$playerDefaults.viewMode}
					onchange={(viewMode) => updatePlayerDefaults({ viewMode })}
				/>
			</DrawerSection>
		</DrawerSection>

		<DrawerSection title={m.settings_playback()}>
			<ToggleRow label={m.settings_keep_screen_awake()} bind:checked={keepScreenAwake} />
			<ToggleRow label={m.settings_count_in()} bind:checked={countIn} />
		</DrawerSection>

		<Disclosure title={m.settings_advanced()} bind:open={showAdvanced} ontoggle={setAdvancedOpen}>
			<p class="card-meta advanced-note">{m.settings_advanced_note()}</p>
			<DrawerSection sub title={m.settings_visual_delay()}>
				<div class="slider-row">
					<input
						type="range"
						aria-label={m.settings_visual_delay()}
						min={PLAYHEAD_MS.min}
						max={PLAYHEAD_MS.max}
						step="10"
						value={calibration.playheadMs}
						oninput={(e) => setSingCalibration({ playheadMs: Number(e.currentTarget.value) }, nextDirectOutput)}
					/>
					<output>{m.sing_ms({ ms: calibration.playheadMs })}</output>
				</div>
				<p class="card-meta hint">{m.sing_playhead_hint()}</p>
			</DrawerSection>
			{#if SING_TIMING_VISIBLE}
				<DrawerSection sub title={m.sing_timing()}>
					<div class="slider-row">
						<input
							type="range"
							aria-label={m.sing_timing()}
							min={TIMING_MS.min}
							max={TIMING_MS.max}
							step="10"
							value={calibration.timingMs}
							onchange={(e) => setSingCalibration({ timingMs: Number(e.currentTarget.value) }, nextDirectOutput)}
						/>
						<output>{m.sing_ms({ ms: calibration.timingMs })}</output>
					</div>
					<p class="card-meta hint">{m.sing_timing_hint()}</p>
				</DrawerSection>
			{/if}
			<DrawerSection sub title={m.settings_audio_route()} headingId="settings-audio-route">
				<Segmented labelledby="settings-audio-route" options={routeOptions} value={audioRoute} onchange={setAudioRoute} />
				<p class="card-meta hint">{m.settings_audio_route_note()}</p>
			</DrawerSection>
			<div class="advanced-block">
				<ToggleRow
					label={m.settings_audio_buffer()}
					checked={$audioDiagnostics.latencyPlayback}
					onchange={(latencyPlayback) => setAudioDiagnostics({ ...$audioDiagnostics, latencyPlayback })}
				/>
				<p class="card-meta hint hint--tight">{m.settings_audio_buffer_hint()}</p>
			</div>
			<button type="button" class="text-link advanced-reset" onclick={resetAdvancedSettings}>
				{m.settings_advanced_reset()}
			</button>
		</Disclosure>

		<!-- The drawer's closing row, like Practice Setup's: More, then the
		     account actions. -->
		<div class="drawer-footer">
			{#if user?.is_superadmin}
				<DrawerLink href={lh('/admin')} label={m.admin_title()} note={m.admin_link_note()} onclick={close} />
			{/if}
			<DrawerLink href={lh('/settings/more')} label={m.settings_more()} note={m.settings_more_note()} onclick={close} />

			{#if user}
				<form method="POST" action="/logout">
					<!-- The page this drawer is open over: logging out from inside a
					     group or piece lands on its guest view (see routes/logout). -->
					<input type="hidden" name="redirectTo" value={deLocalizeHref(page.url.pathname + page.url.search)} />
					<button class="btn btn-danger btn-block" type="submit">{m.settings_log_out()}</button>
				</form>

				{#if confirmingDelete}
					<p class="card-note">
						{m.drawer_delete_account_warning()}
					</p>
					{#if deleteError}<p class="error">{deleteError}</p>{/if}
					<div class="btn-row">
						<button
							type="button"
							class="btn btn-outline"
							onclick={() => (confirmingDelete = false)}
							disabled={deletingAccount}
						>
							{m.action_cancel()}
						</button>
						<form
							method="POST"
							action="/settings?/deleteAccount"
							use:enhance={() => {
								deletingAccount = true;
								deleteError = null;
								return async ({ result }) => {
									if (result.type === 'failure') {
										deletingAccount = false;
										deleteError =
											(result.data as { error?: string } | undefined)?.error ?? m.drawer_could_not_delete_account();
										return;
									}
									if (result.type === 'redirect') {
										close();
										window.location.href = result.location;
									}
								};
							}}
						>
							<button type="submit" class="btn btn-danger" disabled={deletingAccount}>
								{deletingAccount ? m.drawer_deleting() : m.drawer_yes_delete_account()}
							</button>
						</form>
					</div>
				{:else}
					<button
						type="button"
						class="text-link text-link--danger delete-account-link"
						onclick={() => (confirmingDelete = true)}
					>
						{m.drawer_delete_account()}
					</button>
				{/if}
			{/if}

			<!-- Last and quiet: rarely changed after the first visit. -->
			<nav class="language-row" aria-label={m.settings_language()}>
				{#each languageOptions as option (option.value)}
					<button
						type="button"
						class:active={option.value === getLocale()}
						aria-current={option.value === getLocale() ? 'true' : undefined}
						onclick={() => setLanguage(option.value)}
					>
						{option.label}
					</button>
				{/each}
			</nav>
		</div>
	</DrawerShell>
{/if}

<style>
	.account-rows {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	/* Reads as a sub-choice of "Voice" right above it, not a peer field:
	   indented under it, with its label in the drawers' hint style. */
	.split-part {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		margin: 0.5rem 0 0 1rem;
		padding-left: 0.75rem;
		border-left: 2px solid var(--border);
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	/* A range with its value on the right, as Sing's sliders. */
	.slider-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 3.5rem;
		align-items: center;
		gap: 0.6rem;
	}

	.slider-row input {
		display: block;
		width: 100%;
		margin: 0;
		accent-color: var(--accent);
	}

	.slider-row output {
		color: var(--text-muted);
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		text-align: right;
	}

	.hint {
		margin-top: 0.5rem;
		line-height: 1.4;
	}

	/* Under a toggle, which keeps its own bottom margin. */
	.hint--tight {
		margin-top: 0;
	}

	.advanced-block {
		margin-top: 1rem;
	}

	.advanced-note {
		margin: 0 0 1rem;
	}

	.advanced-reset {
		display: block;
		margin-top: 1rem;
	}

	/* Same closing row as Practice Setup's `.menu-footer`. */
	.drawer-footer {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	.value-with-action {
		display: flex;
		align-items: center;
		gap: 0.6rem;
	}

	.text-link {
		flex: 0 0 auto;
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		font-size: 0.8125rem;
		font-weight: 700;
		color: var(--accent);
		cursor: pointer;
		white-space: nowrap;
	}

	.text-link--danger {
		color: var(--danger);
	}

	/* `.text-link` is a flex child of the drawer's own column layout, which
	   stretches it full-width by default — centered and unpadded is what
	   actually reads as "small", sitting quietly under the much louder
	   Log out button rather than matching its width. */
	.delete-account-link {
		align-self: center;
		font-size: 0.75rem;
		font-weight: 400;
		text-decoration: underline;
	}

	.language-row {
		display: flex;
		justify-content: center;
		gap: 0.75rem;
	}

	.language-row button {
		background: none;
		border: none;
		padding: 0.15rem 0.25rem;
		font: inherit;
		font-size: 0.75rem;
		color: var(--text-muted);
		cursor: pointer;
	}

	.language-row button.active {
		color: var(--accent);
		font-weight: 700;
	}

	.inline-edit-row {
		display: flex;
		flex-direction: row;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
	}

	.inline-edit-row input:not([type]) {
		flex: 1 1 auto;
		min-width: 0;
		font: inherit;
		font-size: 0.875rem;
		border: 1px solid var(--border);
		background: var(--surface);
		color: var(--text);
		border-radius: var(--radius-md);
		padding: 0.5rem 0.6rem;
	}

	.error {
		margin: 0.4rem 0 0;
		font-size: 0.8125rem;
		color: var(--danger);
	}

	/* F24: sits under the guest note and the login/register row, set off
	   with a top border so it doesn't read as part of either. */
	.admin-preview-block {
		margin-top: 0.75rem;
		padding-top: 0.75rem;
		border-top: 1px solid var(--border);
	}
</style>
