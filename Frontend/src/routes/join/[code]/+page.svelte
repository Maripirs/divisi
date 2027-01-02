<script lang="ts">
	import AppHeader from '$lib/components/AppHeader.svelte';
	import Logo from '$lib/components/Logo.svelte';
	import LoadingBlock from '$lib/components/LoadingBlock.svelte';
	import HomeworkCard from '$lib/components/HomeworkCard.svelte';
	import WeeklyNoteCard from '$lib/components/WeeklyNoteCard.svelte';
	import SectionChips from '$lib/components/SectionChips.svelte';
	import { filterBySection, hasSectionTags, type SectionFilter } from '$lib/notes/sections';
	import { sectionFilterLabel } from '$lib/notes/sectionLabels';
	import ResponsibilityDateCard from '$lib/components/ResponsibilityDateCard.svelte';
	import Disclosure from '$lib/components/Disclosure.svelte';
	import PieceNotesPanel from '$lib/components/PieceNotesPanel.svelte';
	import { PIECE_NOTES_VISIBLE } from '$lib/features';
	import CarpoolBoard from '$lib/components/CarpoolBoard.svelte';
	import GuestNameMatches, { type NameMatch } from '$lib/components/GuestNameMatches.svelte';
	import { listGuestGroupNotes } from '$lib/api/pieceNotes';
	import { getPieceByTitle } from '$lib/pieces/registry';
	import { pieceAvailability, resourceCount } from '$lib/pieces/availability';
	import type { GuestPiece } from '$lib/api/guest';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { localProfile, ensureLocalId, setDisplayName } from '$lib/localProfile';
	import {
		isOwnedResponsibilitySignup,
		rememberResponsibilitySignup,
		forgetResponsibilitySignup
	} from '$lib/utils/responsibilitySignupOwnership';
	import { withDemoSignups, type DemoSignups } from '$lib/demoSignups';
	import { clearDemoPreviewGuest, demoPreviewGuest, setDemoPreviewGuest, shouldShowAdminPreview } from '$lib/demoPreview';
	import { computeGuestTabs } from './joinTabs';
	import { guestCleanNickname, guestPieceHref, guestTabFromPath, segmentFromPath } from '$lib/cleanUrls';
	import { customTabKey, findRequestedTab } from '$lib/pageTabs';
	import BlockStack from '$lib/blocks/BlockStack.svelte';
	import { deLocalizeHref } from '$lib/paraglide/runtime';
	import { formatRehearsalSchedule } from '../../groups/[id]/rehearsalSchedule';
	import '$lib/styles/shell.css';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import { authHref } from '$lib/authLinks';
	import { formatEventDate } from '$lib/utils/dates';
	import type { PageData } from './$types';
	import {
		collectKnownNames,
		groupHomeworkByDueDate,
		partitionDatesByUpcoming,
		type ResponsibilityRole
	} from '$lib/components/groupCards';

	let { data }: { data: PageData } = $props();

	// Weekly notes' section chips, same behavior as the member tab
	// (`groups/[id]/tabs/WeeklyNotesTab.svelte`).
	let weeklySectionFilter = $state<SectionFilter>('everyone');

	// F43: same bundled-fallback rule as the piece-card block's own filter
	// below, reused so a piece's sort position matches what its F42 display
	// line says it offers.
	function guestPieceResourceCount(piece: GuestPiece): number {
		const bundled = piece.hasMusic || piece.hasPdf ? undefined : getPieceByTitle(piece.title);
		return resourceCount(pieceAvailability(piece.hasMusic, piece.hasPdf, piece.youtubeUrl, bundled));
	}

	// F24: feeds `$lib/demoPreview.ts`'s store, which the globally-mounted
	// `SettingsDrawer` reads to decide whether to show "Preview Admin".
	// Re-runs whenever `data.result` changes (a fresh join code, or an
	// `invalidateAll()`), and the cleanup clears the store both between
	// runs and when this page is left entirely, so the drawer never
	// offers preview for a group the visitor isn't looking at any more.
	$effect(() => {
		let cancelled = false;
		void data.result.then((result) => {
			if (cancelled) return;
			if (result.error === null) {
				setDemoPreviewGuest({ joinCode: data.code, adminPreviewAvailable: result.group.adminPreviewAvailable });
			} else {
				clearDemoPreviewGuest();
			}
		});
		return () => {
			cancelled = true;
			clearDemoPreviewGuest();
		};
	});

	// The tab asked for: a tab key, or a custom page's slug straight from the
	// URL. Anything not actually visible once `result` resolves falls back to
	// the first visible tab (`shownTab` in the markup). A returning guest on
	// a group's clean URL (`/sfcc/carpool`, rerouted here by `src/hooks.ts`)
	// gets that tab from the address bar the same way.
	const cleanPath = deLocalizeHref(page.url.pathname);
	let tab = $state<string>(
		page.url.searchParams.get('tab') ?? guestTabFromPath(cleanPath) ?? segmentFromPath(cleanPath) ?? 'tracks'
	);

	// Piece links stay on the clean URL (`/sfcc/der-abend`) only for a
	// guest already viewing the group there, see `guestCleanNickname`;
	// everyone else keeps `/piece/{id}?code=...`.
	const guestNickname = $derived(guestCleanNickname(deLocalizeHref(page.url.pathname), !!page.data.user));
	function guestPieceLink(pieceId: string, pieces: GuestPiece[], query = ''): string {
		const slug = pieces.find((p) => p.pieceId === pieceId)?.slug ?? null;
		return guestPieceHref({ piece_id: pieceId, slug }, data.code, guestNickname, query);
	}

	// F23: local-only responsibility self-signup. A visitor with no account
	// signs themselves up straight from this read-only guest view; the
	// Backend (B19) mints their anonymous participant on the first such
	// action and sets a device cookie (threaded first-party by
	// `/join/[code]/responsibilities/signups`). The display name is
	// prompted lazily, once, then reused from the local profile.
	//
	// B21: right after that first name is typed, before the signup itself
	// fires, check `/join/[code]/name-matches` for another guest already in
	// this group with the same name. A hit shows "is this you?"; confirming
	// one threads `claimUserId` into the signup call so the Backend folds
	// this device into that existing row instead of minting a duplicate.
	// Declining (or no match at all) proceeds exactly as before.
	const roleKey = (dateId: string, roleId: string) => `${dateId}:${roleId}`;
	let promptingKey = $state<string | null>(null);
	let nameDraft = $state('');
	let busyKey = $state<string | null>(null);
	// F34: "have I already signed up for this role" used to live in a
	// purely in-memory `doneKeys` set, which lost the answer on reload.
	// `isOwnedResponsibilitySignup` (persisted) is the single source of
	// truth now, checked against each role's own signup rows below, so
	// there's only one tracker rather than two that could disagree.
	let removingId = $state<string | null>(null);
	let errorByKey = $state<Record<string, string>>({});
	let saveRequiredKey = $state<string | null>(null);
	let matchKey = $state<string | null>(null);
	let matchName = $state('');
	let matchCandidates = $state<NameMatch[]>([]);
	let pendingSignup = $state<{ dateId: string; roleId: string } | null>(null);

	// The public demo's sign-ups live in this page only: they show up like
	// real ones, are never sent, and are gone on reload.
	const isDemo = $derived(shouldShowAdminPreview($demoPreviewGuest));
	let demoSignups = $state<DemoSignups>({});

	function demoSignup(key: string, name: string) {
		promptingKey = null;
		demoSignups = { ...demoSignups, [key]: name };
	}

	function removeDemoSignup(key: string) {
		const { [key]: _removed, ...rest } = demoSignups;
		demoSignups = rest;
	}

	async function requestSignup(dateId: string, roleId: string) {
		if ($localProfile.displayName.trim().length === 0) {
			promptingKey = roleKey(dateId, roleId);
			nameDraft = '';
			return;
		}
		if (isDemo) return demoSignup(roleKey(dateId, roleId), $localProfile.displayName.trim());
		await doSignup(dateId, roleId);
	}

	async function confirmName(dateId: string, roleId: string) {
		const name = nameDraft.trim();
		if (!name) return;
		const key = roleKey(dateId, roleId);
		if (isDemo) return demoSignup(key, name);
		setDisplayName(name);
		promptingKey = null;
		busyKey = key;
		try {
			const res = await fetch(`/join/${data.code}/name-matches?name=${encodeURIComponent(name)}`);
			const body = (await res.json()) as { ok: true; matches: NameMatch[] } | { ok: false };
			if (body.ok && body.matches.length > 0) {
				pendingSignup = { dateId, roleId };
				matchName = name;
				matchCandidates = body.matches;
				matchKey = key;
				busyKey = null;
				return;
			}
		} catch {
			// A failed match check just falls through to a plain signup below
			// — worst case a brand-new participant is minted, same as if this
			// check didn't exist at all.
		}
		await doSignup(dateId, roleId);
	}

	function confirmMatch(userId: string) {
		const pending = pendingSignup;
		matchKey = null;
		matchCandidates = [];
		pendingSignup = null;
		if (pending) void doSignup(pending.dateId, pending.roleId, userId);
	}

	function declineMatch() {
		const pending = pendingSignup;
		matchKey = null;
		matchCandidates = [];
		pendingSignup = null;
		if (pending) void doSignup(pending.dateId, pending.roleId);
	}

	async function doSignup(dateId: string, roleId: string, claimUserId?: string) {
		const key = roleKey(dateId, roleId);
		busyKey = key;
		saveRequiredKey = null;
		errorByKey = { ...errorByKey, [key]: '' };
		try {
			const res = await fetch(`/join/${data.code}/responsibilities/signups`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					dateId,
					roleId,
					localId: ensureLocalId(),
					displayName: $localProfile.displayName,
					claimUserId
				})
			});
			const body = (await res.json()) as
				| { ok: true; signup: { id: string } }
				| { ok: false; error: 'save-required' }
				| { ok: false; error: 'conflict'; message?: string }
				| { ok: false; error: 'server' };
			if (body.ok) {
				// F34: remember this signup as ours so the "Remove me" control
				// shows up for it once `result.responsibilities` reloads below,
				// and again on a later page visit.
				rememberResponsibilitySignup(body.signup.id);
				await invalidateAll();
			} else if (body.error === 'save-required') {
				saveRequiredKey = key;
			} else if (body.error === 'conflict') {
				errorByKey = { ...errorByKey, [key]: body.message || m.responsibilities_signup_conflict() };
			} else {
				errorByKey = { ...errorByKey, [key]: m.responsibilities_signup_failed() };
			}
		} catch {
			errorByKey = { ...errorByKey, [key]: m.responsibilities_signup_failed() };
		} finally {
			busyKey = null;
		}
	}

	// F34: a guest removes their own earlier signup, resolved by the new
	// proxy the same cookie/`local_id` way the create call above is.
	async function removeSignup(dateId: string, roleId: string, signupId: string) {
		const key = roleKey(dateId, roleId);
		removingId = signupId;
		errorByKey = { ...errorByKey, [key]: '' };
		try {
			const res = await fetch(
				`/join/${data.code}/responsibilities/signups/${signupId}?localId=${encodeURIComponent(ensureLocalId())}`,
				{ method: 'DELETE' }
			);
			const body = (await res.json()) as
				| { ok: true }
				| { ok: false; error: 'forbidden' | 'conflict' | 'server'; message?: string };
			if (body.ok) {
				forgetResponsibilitySignup(signupId);
				await invalidateAll();
			} else {
				errorByKey = { ...errorByKey, [key]: body.message || m.responsibilities_removal_failed() };
			}
		} catch {
			errorByKey = { ...errorByKey, [key]: m.responsibilities_removal_failed() };
		} finally {
			removingId = null;
		}
	}

	// F20 guest expansion: which track cards have their "Piece Notes"
	// disclosure open. Lazy — the panel only mounts (and fetches) once a
	// card is expanded.
	let notesExpanded = $state<Record<string, boolean>>({});

	// The old B10 guest-password gate that lived here is gone: a valid join
	// code now authorizes the group's guest view on its own, so
	// `/join/[code]/data` never comes back "password-required". The guest
	// password survives only on the bare `/piece/[id]` link (no `?code=`),
	// handled in `routes/piece/[id]/+page.server.ts` +
	// `routes/piece/[id]/+page.svelte`. `/join/[code]/auth/+server.ts` stays
	// as the endpoint that gate POSTs to.
</script>

<!-- Shared between the resolved `error: 'server'` case and the `{:catch}`
     branch: both mean "the Backend fetch failed and a retry is the fix". A
     rejected promise (network error, unexpected status) and a mapped
     `error: 'server'` result should look identical to the visitor, so the
     card lives in one snippet rather than being duplicated. -->
{#snippet serverErrorCard()}
	<!-- Nearly always a cold-started backend (Render free tier, ~30s to
	     wake): the request that landed here just triggered the wake-up, so
	     an immediate retry usually succeeds. Offer that inline rather than
	     making the visitor guess that a manual refresh fixes it. -->
	<div class="content-narrow">
	<section class="card">
		<p class="card-title">{m.join_something_went_wrong()}</p>
		<p class="card-meta">{m.errors_could_not_reach_server()}</p>
		<button type="button" class="btn btn-primary btn-block" onclick={() => location.reload()}>
			{m.piece_retry()}
		</button>
		<a class="btn btn-outline btn-block" href={lh('/join')}>{m.join_back()}</a>
	</section>
	</div>
{/snippet}

<main class="shell join-result">
	{#await data.result}
		<!-- Shell + spinner paint immediately while the guest fetch fan-out
		     streams in (see +page.ts for why the promise is unawaited). -->
		<div class="content-narrow">
		<div class="hero">
			<Logo size={48} />
		</div>
		<LoadingBlock />
		</div>
	{:then result}
		{#if result.error !== null}
			<!-- No group to head the page (not-found / server), so lead with
			     the logo instead. `error === null` is exactly the "has a
			     group" variant of the union. -->
			<div class="hero">
				<Logo size={48} />
			</div>
		{/if}

		{#if result.error === 'not-found'}
			<div class="content-narrow">
			<section class="card">
				<p class="card-title">{m.join_code_not_found()}</p>
				<p class="card-meta">
					{m.join_code_not_found_body({ code: data.code })}
				</p>
				<a class="btn btn-outline btn-block" href={lh('/join')}>{m.join_try_another_code()}</a>
			</section>
			</div>
		{:else if result.error === 'server'}
			{@render serverErrorCard()}
		{:else if result.group}
			{@const tabs = computeGuestTabs(result)}
			{@const shownTab = findRequestedTab(tab, tabs.map((t) => t.key)) ?? tabs[0]?.key ?? 'tracks'}
			{@const customPage = result.customPages.find((p) => customTabKey(p.slug) === shownTab)}
			{@const knownNames = collectKnownNames({
				responsibilities: result.responsibilities,
				carpoolPosts: result.carpoolPosts
			})}
			<!-- No member roster here on purpose -- see `collectKnownNames`'s own
			     doc comment (groupCards.ts): a guest page never exposes the
			     member list, so this datalist must not either. Shared by every
			     "type your name" input below (this page's own Responsibilities
			     self-signup prompt, and `CarpoolGuestNamePrompt`'s input inside
			     `CarpoolBoard`) via the plain HTML `list`/`id` link, not a prop
			     -- it works across component boundaries for free, so nothing
			     downstream needs this list threaded through as a prop. -->
			<datalist id="guest-known-names">
				{#each knownNames as name (name)}
					<option value={name}></option>
				{/each}
			</datalist>
			<AppHeader title={result.group.groupName} homeHref={lh('/welcome')} />

			<!-- The persistent "browsing as a guest, sign in" banner, and later
			     the one-time post-signup "you're only on this device" banner,
			     used to live here. Both removed (2026-09-11 and today,
			     respectively): the human found them redundant now that
			     Settings already covers the same ground for a guest -
			     `settings_guest_note` plus Save-across-devices / Log in / Create
			     account, see `SettingsDrawer.svelte`. The gear icon in
			     `AppHeader` is the one, quieter way in now. -->

			{#if tabs.length > 1 || !result.tracksVisible}
				<!-- F31/B31: same shared-tab-list shape the member side uses
				     (`groupTabs.ts`'s `computeGroupTabs`) — every entry is a
				     plain `<button>` now that carpool dropped its own
				     `pages/[slug]` route (`joinTabs.ts`). F38: `.tab-strip`
				     keeps this one row on mobile instead of wrapping. -->
				<div class="tabs tab-strip" role="tablist">
					{#each tabs as t (t.key)}
						<button class="tab" class:active={shownTab === t.key} onclick={() => (tab = t.key)}>{t.label}</button>
					{/each}
				</div>
			{/if}

			{#if customPage}
				<!-- Someone signed in only sees this page when they couldn't join the
				     group, so they have no answer to give. -->
				<BlockStack
					page={customPage}
					target={page.data.user ? null : { url: `/join/${data.code}/block-responses`, guestCode: data.code }}
				/>
			{:else if shownTab === 'homework' && result.homeworkVisible}
				{#if result.homework.length === 0}
					<p class="empty">{m.join_no_homework()}</p>
				{:else}
					<!-- Same current/past split + one-header-per-due-date grouping
					     as the member Homework tab, via the shared
					     `groupHomeworkByDueDate` helper (`groupCards.ts`) — this
					     page used to just dump every item into one flat, ungrouped
					     list, the one place guest and member homework had quietly
					     drifted apart. -->
					{@const {
						current: currentHomework,
						past: pastHomework,
						currentGroups: currentHomeworkGroups,
						pastGroups: pastHomeworkGroups
					} = groupHomeworkByDueDate(
						result.homework.map((hw) => ({
							...hw,
							pieceHref: hw.pieceId && result.tracksVisible ? guestPieceLink(hw.pieceId, result.group.pieces) : null
						})),
						(hw) => hw.dueDate,
						m.home_no_due_date()
					)}
					{#snippet homeworkDateGroup(group: (typeof currentHomeworkGroups)[number])}
						<details class="card date-group" open>
							<summary class="card-eyebrow">
								<span>{group.label}</span>
								<span class="chevron" aria-hidden="true"></span>
							</summary>
							{#each group.items as hw (hw.id)}
								<HomeworkCard item={hw} />
							{/each}
						</details>
					{/snippet}
					{#if currentHomework.length === 0}
						<p class="empty">{m.join_no_homework()}</p>
					{:else}
						<div class="card-grid">
							{#each currentHomeworkGroups as group (group.label)}
								{@render homeworkDateGroup(group)}
							{/each}
						</div>
					{/if}
					{#if pastHomework.length > 0}
						<details class="past-dates">
							<summary>{m.homework_past_heading({ count: pastHomework.length })}</summary>
							{#each pastHomeworkGroups as group (group.label)}
								{@render homeworkDateGroup(group)}
							{/each}
						</details>
					{/if}
				{/if}
			{:else if shownTab === 'weeklyNotes' && result.weeklyNotesVisible}
				{#if result.weeklyNotes.length === 0}
					<p class="empty">{m.join_no_weekly_notes()}</p>
				{:else}
					{@const showSectionChips = hasSectionTags(result.weeklyNotes)}
					{@const visibleNotes = showSectionChips
						? filterBySection(result.weeklyNotes, weeklySectionFilter)
						: result.weeklyNotes}
					{#if showSectionChips}
						<SectionChips bind:value={weeklySectionFilter} />
					{/if}
					{#if visibleNotes.length === 0}
						<p class="empty">{m.notes_sections_empty({ section: sectionFilterLabel(weeklySectionFilter) })}</p>
					{/if}
					<div class="card-grid">
					{#each visibleNotes as n (n.id)}
						<WeeklyNoteCard item={n} />
					{/each}
					</div>
				{/if}
			{:else if shownTab === 'responsibilities' && result.responsibilitiesVisible}
				<!-- Guest coverage view: same signup names a member sees, just
				     never an email or account id (see the Backend's
				     `ResponsibilityGuestRoleCoverageOut`), plus F23's
				     local-only "Sign me up" per role for an open/unlocked date. -->
				<div class="content-narrow">
				{#if result.responsibilities.length === 0}
					<p class="empty">{m.join_no_responsibilities()}</p>
				{:else}
					<!-- Upcoming-first split, same shared helper the member
					     Responsibilities tab uses (`groupCards.ts`'s
					     `partitionDatesByUpcoming`), but unlike that tab's
					     single-select chip strip, a guest gets every upcoming
					     date's full roster at once (nothing to click through to
					     find out if a date still needs people). Past dates
					     collapse under the same disclosure pattern. -->
					{@const { upcoming: upcomingResponsibilities, past: pastResponsibilities } =
						partitionDatesByUpcoming(withDemoSignups(result.responsibilities, demoSignups))}
					{#snippet responsibilityDate(d: (typeof result.responsibilities)[number])}
						{#snippet signupControl(role: ResponsibilityRole)}
							{@const key = roleKey(d.id, role.roleId)}
							<!-- F34: "am I already signed up for this role" is derived
							     from `isOwnedResponsibilitySignup`, checked per signup row
							     rather than tracked separately, so this can never disagree
							     with the "Remove me" controls below it. -->
							{@const mySignedUp =
								key in demoSignups || (role.signups ?? []).some((s) => isOwnedResponsibilitySignup(s.id))}
							<!-- Read-only names, same list the member tab's `roleExtra`
							     renders (`ResponsibilitiesTab.svelte`); a guest can't act
							     on anyone else's signup, only one it created itself
							     (F29's `carpoolOwnership.ts` trick, since the guest-facing
							     signup shape carries no `user_id` to compare against). -->
							{#each role.signups ?? [] as s (s.id)}
								<div class="list-row">
									<span class="dim">{s.name}</span>
									{#if s.id === key}
										<button type="button" class="text-link" onclick={() => removeDemoSignup(key)}>
											{m.groups_remove_me()}
										</button>
									{:else if !d.locked && !d.canceled && isOwnedResponsibilitySignup(s.id)}
										<button
											type="button"
											class="text-link"
											onclick={() => void removeSignup(d.id, role.roleId, s.id)}
											disabled={removingId === s.id}
										>
											{m.groups_remove_me()}
										</button>
									{/if}
								</div>
							{/each}
							{#if !d.locked && !d.canceled && !page.data.user}
								<div class="signup-control">
									{#if key in demoSignups}
										<p class="card-meta" role="status">{m.responsibilities_demo_signup()}</p>
									{:else if mySignedUp}
										<!-- Nothing else to show: the "Remove me" control next
										     to this browser's own name above already reflects
										     the signed-up state. -->
									{:else if promptingKey === key}
										<form
											class="signup-name-form"
											onsubmit={(e) => {
												e.preventDefault();
												void confirmName(d.id, role.roleId);
											}}
										>
											<label class="field">
												<span>{m.responsibilities_name_prompt()}</span>
												<input bind:value={nameDraft} required autocomplete="name" list="guest-known-names" />
											</label>
											<div class="btn-row">
												<button
													type="button"
													class="text-link"
													onclick={() => (promptingKey = null)}
													disabled={busyKey === key}
												>
													{m.join_not_now()}
												</button>
												<button
													type="submit"
													class="btn btn-primary"
													disabled={busyKey === key || nameDraft.trim().length === 0}
												>
													{busyKey === key ? m.responsibilities_signing_up() : m.responsibilities_sign_me_up()}
												</button>
											</div>
										</form>
									{:else if matchKey === key}
										<GuestNameMatches
											name={matchName}
											matches={matchCandidates}
											onConfirm={confirmMatch}
											onDecline={declineMatch}
										/>
									{:else}
										<button
											type="button"
											class="btn btn-outline"
											onclick={() => void requestSignup(d.id, role.roleId)}
											disabled={busyKey === key}
										>
											{busyKey === key ? m.responsibilities_signing_up() : m.responsibilities_sign_me_up()}
										</button>
									{/if}

									{#if saveRequiredKey === key}
										<p class="signup-save-required">
											{m.responsibilities_save_required()}
											<a class="text-link" href={lh(authHref('register', page.url.pathname + page.url.search))}>{m.settings_create_account()}</a>
										</p>
									{/if}
									{#if errorByKey[key]}
										<p class="error">{errorByKey[key]}</p>
									{/if}
								</div>
							{/if}
						{/snippet}
						<ResponsibilityDateCard
							item={{
								id: d.id,
								date: d.date,
								notes: d.notes,
								locked: d.locked,
								canceled: d.canceled,
								scheduleGroups: d.schedules.map((s) => ({
									scheduleId: s.scheduleName,
									scheduleName: s.scheduleName,
									roles: s.roles.map((r) => ({
										...r,
										signups: r.signups.map((sg) => ({ ...sg, userId: null }))
									}))
								}))
							}}
							roleExtra={signupControl}
						/>
					{/snippet}

					<p class="card-eyebrow">{m.responsibilities_upcoming_heading()}</p>
					{#if upcomingResponsibilities.length === 0}
						<p class="card-meta">{m.responsibilities_no_upcoming()}</p>
					{:else}
						{#each upcomingResponsibilities as d (d.id)}
							{@render responsibilityDate(d)}
						{/each}
					{/if}

					{#if pastResponsibilities.length > 0}
						<!-- History collapsed below upcoming, same pattern as the
						     member Responsibilities tab's `.past-dates` (styled
						     locally in this file's own `<style>` block, not shared:
						     see `ResponsibilitiesTab.svelte`'s copy for the
						     canonical version and `HomeworkTab.svelte`'s
						     `.past-homework` for the same precedent). -->
						<details class="past-dates">
							<summary>
								{m.responsibilities_past_heading({ count: pastResponsibilities.length })}
							</summary>
							{#each pastResponsibilities as d (d.id)}
								{@render responsibilityDate(d)}
							{/each}
						</details>
					{/if}
				{/if}
				</div>
			{:else if shownTab === 'carpool' && result.carpoolVisible}
				<!-- B31/F36: carpool as a plain guest tab, same `CarpoolBoard`
				     the member/admin route renders (`groups/[id]/tabs/
				     CarpoolTab.svelte`), just fed from this page's own
				     resolved guest data instead of a form-action `PageData`.
				     `isAdmin={false}`/`userId=""`: a guest is never an admin,
				     and ownership here is decided by `guest` (`isGuest`
				     inside `CarpoolBoard`, via `carpoolOwnership.ts`), not by
				     comparing a real user id. `form={null}`: every write goes
				     through the `/join/[code]/carpool/...` fetch proxies
				     `CarpoolBoard` swaps to whenever `guest` is set, never a
				     SvelteKit form action. -->
				<CarpoolBoard
					isAdmin={false}
					userId=""
					events={result.carpoolEvents}
					selectedEventId={result.carpoolSelectedEventId}
					posts={result.carpoolPosts}
					form={null}
					guest={{ code: data.code }}
				/>
			{:else if shownTab === 'about' && result.aboutVisible && result.about}
				<!-- B33/F39: read-only guest counterpart to the member Info/About
				     tab (`groups/[id]/tabs/AboutTab.svelte`'s own non-admin
				     branch) — same two pieces of content, none of the editors,
				     no "Leave group"/join-link controls (a guest is already past
				     the join link, and has nothing to "leave"). -->
				<div class="content-narrow">
				<section class="card">
					<p class="card-eyebrow">{m.groups_about_tab_title()}</p>
					<p class="card-meta body">{result.about.description || m.groups_no_description()}</p>
					{#if result.about.rehearsalWeekday !== null && result.about.rehearsalTime !== null}
						<div class="list-row">
							<span>{m.groups_rehearsals()}</span>
							<span class="dim">{formatRehearsalSchedule(result.about.rehearsalWeekday, result.about.rehearsalTime)}</span>
						</div>
					{/if}
					{#if result.groupResources.length > 0}
						<p class="card-eyebrow">{m.groups_resources()}</p>
						{#each result.groupResources as r (r.id)}
							<div class="list-row">
								<a class="text-link" href={r.url} target="_blank" rel="noopener noreferrer">{r.label}</a>
							</div>
						{/each}
					{/if}
				</section>
				</div>
			{:else}
				<!-- Same as the member group page's Tracks tab: a guest only sees
				     pieces that actually have a practice file wired up (no dead
				     "not wired up" entries), each its own card with the same
				     circle-play icon button as the personal Library. -->
				<!-- F43: most-resourced pieces first, same rule and shared helper
				     as the member Tracks tab's sort. `.sort()` on a copy with no
				     secondary key: JS's stable sort keeps ties in their pre-sort
				     relative order on its own. -->
				{@const visiblePieces = [
					...result.group.pieces.filter(
						(piece) => getPieceByTitle(piece.title) || piece.hasMusic || piece.hasPdf
					)
				].sort((a, b) => guestPieceResourceCount(b) - guestPieceResourceCount(a))}
				{#if visiblePieces.length === 0}
					<p class="empty">{m.library_no_tracks()}</p>
				{:else}
					<div class="card-grid">
					{#each visiblePieces as piece (piece.pieceId)}
						<!-- Bundled-title match is only a fallback for a piece with
						     nothing of its own wired up yet — real uploaded content
						     (even under a title that happens to match a bundled
						     piece) always wins. See the group Tracks tab's
						     identical fix for the real bug this closed. -->
						{@const bundled = piece.hasMusic || piece.hasPdf ? undefined : getPieceByTitle(piece.title)}
						{@const practiceId = bundled ? bundled.id : piece.pieceId}
						<!-- F42/F43: shared with the sort above via `$lib/pieces/
						     availability` so the two never drift — same has-music/
						     has-pdf/youtube-url vocabulary as the member Tracks tab's
						     admin badge row, counting the bundled fixture's own
						     player/PDF/reference too so a demo piece (no Backend
						     flags set) still shows what it offers. -->
						{@const availability = pieceAvailability(piece.hasMusic, piece.hasPdf, piece.youtubeUrl, bundled)}
						{@const availableHasPlayer = availability.hasPlayer}
						{@const availableHasReference = availability.hasReference}
						{@const availableHasPdf = availability.hasPdf}
						<!-- Rides the admin-set default tempo along on the practice
						     link, same `?defaultTempo=` convention as the member
						     Tracks tab's `tempoQuery` (`TracksTab.svelte`);
						     `guestPieceHref` merges it after any `?code=`. A
						     bundled fallback keeps its own `/piece/{id}` link, since
						     the piece's slug names the Backend piece instead. -->
						{@const tempoQuery = piece.defaultTempoBpm ? `?defaultTempo=${piece.defaultTempoBpm}` : ''}
						<section class="card track-card">
							<div class="track-card-row">
								<div class="track-info">
									<p class="card-title">{piece.title}</p>
									<p class="card-meta">{m.join_shared({ date: formatEventDate(piece.distributedAt) })}</p>
									{#if availableHasPlayer || availableHasReference || availableHasPdf}
										<!-- Present-only "what's available" line, same
										     compact format as the member card's. -->
										<p class="card-meta">
											{[
												availableHasPlayer ? m.groups_track_has_music() : null,
												availableHasReference ? m.groups_track_has_reference() : null,
												availableHasPdf ? m.groups_track_has_pdf() : null
											]
												.filter(Boolean)
												.join(' · ')}
										</p>
									{/if}
								</div>
								<a
									class="piece-action piece-action--primary"
									href={lh(
										bundled
											? guestPieceHref({ piece_id: practiceId }, data.code, null, tempoQuery)
											: guestPieceLink(practiceId, result.group.pieces, tempoQuery)
									)}
									aria-label={m.join_open_player()}
								>
									<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
										<path d="M8 5v14l11-7z" />
									</svg>
								</a>
							</div>
							<!-- F20 guest expansion: read-only "From the director" notes,
							     same disclosure the member Rehearsal Tracks cards have.
							     Lazy — nothing fetches until expanded. -->
							{#if PIECE_NOTES_VISIBLE}
							<Disclosure
								variant="inline"
								bind:open={
									() => notesExpanded[piece.pieceId] ?? false,
									(v) => (notesExpanded[piece.pieceId] = v)
								}
							>
								{#snippet summary()}{m.piece_notes_title()}{/snippet}
								{#snippet children()}
									{#if notesExpanded[piece.pieceId]}
										<PieceNotesPanel
											pieceId={piece.pieceId}
											chrome="bare"
											directorLoader={() => listGuestGroupNotes(data.code, piece.pieceId)}
										/>
									{/if}
								{/snippet}
							</Disclosure>
							{/if}
						</section>
					{/each}
					</div>
				{/if}
			{/if}
		{/if}
	{:catch}
		<!-- The promise rejected outright (not one of the three mapped guest
		     errors). Show the same retry card as `error: 'server'`; the hero
		     goes with it since there's no group to head the page. -->
		<div class="hero">
			<Logo size={48} />
		</div>
		{@render serverErrorCard()}
	{/await}
</main>

<style>
	.join-result {
		padding-bottom: 3rem;
	}

	.hero {
		display: flex;
		justify-content: center;
		padding: 0.5rem 0 1rem;
	}

	/* `.track-info`, `.piece-action` live in shell.css. F20 made the guest
	   track card a column (info+play row, then the "Piece Notes" disclosure)
	   just like the member Rehearsal Tracks cards, so override shell's row. */
	.track-card {
		flex-direction: column;
		align-items: stretch;
	}

	.track-card-row {
		display: flex;
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	/* Past-dates disclosure, same treatment as ResponsibilitiesTab's
	   `.past-dates` (muted text-link summary) plus `HomeworkTab.svelte`'s
	   `.past-homework`. This one also stacks full `ResponsibilityDateCard`s
	   rather than chips, so it needs its own gap where those relied on the
	   `.date-strip`/`.shell` flex gap around them. */
	.past-dates {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	.past-dates summary {
		cursor: pointer;
		color: var(--text-muted);
		font-size: 0.8125rem;
		padding: 0.35rem 0;
	}

	/* Homework's per-due-date collapsible card, same shape as
	   `HomeworkTab.svelte`'s own `.date-group` (not shared -- this file
	   keeps its own copy, same convention as `.past-dates` above). The
	   eyebrow doubles as the tappable summary; `.chevron`'s base look lives
	   in the shared `shell.css` already imported here, only the open-state
	   rotation needs restating per file. */
	.date-group summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.5rem;
		cursor: pointer;
		list-style: none;
	}

	.date-group summary::-webkit-details-marker {
		display: none;
	}

	.date-group[open] > summary .chevron {
		transform: rotate(225deg);
	}

	/* F23: the per-role local-only signup control, sitting under a role's
	   coverage row inside `ResponsibilityDateCard`'s `roleExtra` slot. */
	.signup-control {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		margin-top: 0.4rem;
	}

	.signup-name-form {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.signup-save-required {
		margin: 0;
		font-size: 0.8125rem;
		color: var(--text-muted);
		display: flex;
		align-items: center;
		gap: 0.4rem;
		flex-wrap: wrap;
	}
</style>
