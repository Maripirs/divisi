<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto, replaceState } from '$app/navigation';
	import AppHeader from '$lib/components/AppHeader.svelte';
	import RoleSwitch from '$lib/components/RoleSwitch.svelte';
	import GroupGuestGate from '$lib/components/GroupGuestGate.svelte';
	import HomeworkTab from './tabs/HomeworkTab.svelte';
	import TracksTab from './tabs/TracksTab.svelte';
	import WeeklyNotesTab from './tabs/WeeklyNotesTab.svelte';
	import MembersTab from './tabs/MembersTab.svelte';
	import ResponsibilitiesTab from './tabs/ResponsibilitiesTab.svelte';
	import CarpoolTab from './tabs/CarpoolTab.svelte';
	import TeamsTab from './tabs/TeamsTab.svelte';
	import AboutTab from './tabs/AboutTab.svelte';
	import { computeGroupTabs, pickInitialTab, type BuiltinTabKey } from './groupTabs';
	import { readOnlyActivePages, writeOnlyActivePages } from './adminPagesPref';
	import '$lib/styles/shell.css';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import { deLocalizeHref } from '$lib/paraglide/runtime';
	import { cleanTabUrl, memberTabFromPath } from '$lib/cleanUrls';
	import { isPastDueDate } from '$lib/utils/dates';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	// The seven built-in tabs switch with local `$state` (zero navigation) —
	// see `groupTabs.ts`.
	type Tab = BuiltinTabKey;

	// Admin mode is a *view* of this same group page, not a separate
	// destination (UX_WIREFRAME.md's Admin Experience) — reachable via the
	// role switcher below, or a direct `?view=admin` link (what the old
	// `/groups/[id]/admin` route now redirects to). Defaults to member
	// view even for an admin, per the human's call on this doc's own open
	// question ("member or admin view by default?").
	let mode = $state<'member' | 'admin'>(page.url.searchParams.get('view') === 'admin' ? 'admin' : 'member');

	// B35: the role switch used to be pure client state — it flipped `mode`
	// (driving tab visibility, `groupTabs.ts`) but never touched the URL, so
	// the already-fetched page data (carpool posts, in particular — see
	// `+page.server.ts`) kept whatever redaction the *real* admin's initial
	// fetch got, regardless of which mode the toggle showed. Writing `view`
	// back into the URL makes `goto` re-run this page's (and its layout's)
	// `load` functions — they already read `url.searchParams`, so no
	// `invalidate()` call is needed — which is what makes admin-only data
	// actually follow the toggle instead of just the tab strip. `mode` is
	// still updated locally too, for instant tab-strip feedback while the
	// (brief) navigation is in flight.
	function switchMode() {
		const next = mode === 'admin' ? 'member' : 'admin';
		mode = next;
		// `window.location`, not `page.url`: a tab switch on a nicknamed
		// group rewrites the address bar (`selectTab` below) without a
		// navigation, which `page.url` never sees.
		const url = new URL(window.location.href);
		url.searchParams.set('view', next);
		goto(`${url.pathname}${url.search}`, { replaceState: true, keepFocus: true, noScroll: true });
	}
	// `data.gate`: a logged-out visitor on a password-gated group's bare link
	// (`+layout.server.ts`'s `resolveGroupGuestGate`), where the
	// `<GroupGuestGate>` card in the markup is the entire page. A truthiness
	// check, not `'gate' in data`: the shared layout always returns a `gate`
	// key (see its own doc comment on why), just `undefined` outside this
	// branch. `data.group` stays `GroupOut | undefined` in `PageData` for
	// the same reason regardless of which branch we're actually in
	// (TypeScript can't correlate two independently-optional fields), so the
	// two spots below that read it while still inside a `data.gate ?`
	// ternary use `!`: see `groupTabs.ts`'s `assertUngated` doc comment for
	// the full story; there's no assertion-function equivalent usable
	// inside a ternary.
	const isAdmin = data.gate ? false : data.group!.role === 'admin';

	// Admin view's "Show only active pages" option (About tab's page
	// visibility card): off until `onMount` reads this browser's saved
	// choice, since localStorage doesn't exist during SSR. So the strip can
	// briefly show every tab on first paint before trimming itself.
	let onlyActivePages = $state(false);

	// F31/B31: the ordered, filtered, labeled built-in tab list. See
	// `groupTabs.ts`.
	let tabs = $derived(data.gate ? [] : computeGroupTabs(data, mode, onlyActivePages));

	// Homework (the "primary" tab) is the default landing tab only while
	// there's active homework (no due date, or due today or later: the same
	// "current" rule the Homework tab's own active/past split uses, see
	// `groupHomeworkByDueDate`). With none, or only past-due entries, or the
	// tab hidden from this member, it's a dead end, so Rehearsal Tracks is
	// the one that's actually useful to land on then. A deep link (`?tab=responsibilities`,
	// used by Home's "Upcoming responsibilities" list, and by a custom
	// page's own tab strip linking back here) overrides that default when
	// the requested tab is actually reachable.
	// Clean URLs: `/sfcc/carpool` renders this route (see `src/hooks.ts`'s
	// `reroute`) with the address bar left on the clean URL, so the tab
	// segment is read back from it. An explicit `?tab=` still wins.
	const requestedTab =
		(page.url.searchParams.get('tab') as Tab | null) ?? memberTabFromPath(deLocalizeHref(page.url.pathname));
	// The initial tab only: later tab changes are the strip's own clicks.
	// svelte-ignore state_referenced_locally
	let tab = $state<Tab>(
		data.gate
			? 'tracks'
			: pickInitialTab(
					requestedTab,
					tabs.map((t) => t.key),
					data.homework.some((hw) => hw.due_date === null || !isPastDueDate(hw.due_date))
				)
	);

	// One-time confirmation right after `/groups/new` creates this group —
	// UX_WIREFRAME.md's Create Group Flow wants a "created" screen with the
	// join code and quick next actions; shown as a dismissable banner here
	// rather than a separate route, since a brand-new group is otherwise
	// just this same admin view.
	// Deep links into a page the saved option now hides (`?tab=teams` with
	// Teams off) fall back the same way a member's hidden-tab link does
	// (`pickInitialTab`), rather than opening a tab the strip doesn't show:
	// the admin chose the trimmed strip, and About (always shown) is one
	// click from turning the option off again.
	onMount(() => {
		if (data.gate || !readOnlyActivePages(data.group!.id)) return;
		onlyActivePages = true;
		const visible = tabs.map((t) => t.key);
		if (!visible.includes(tab)) {
			tab = pickInitialTab(
				requestedTab,
				visible,
				data.homework.some((hw) => hw.due_date === null || !isPastDueDate(hw.due_date))
			);
		}
	});

	function setOnlyActivePages(on: boolean) {
		onlyActivePages = on;
		writeOnlyActivePages(data.group!.id, on);
	}

	// With the option on, the active tab can drop out of the strip later
	// too: switching back from member view onto a page that's off, or a
	// page settings save. Land on the first visible tab instead of showing
	// one the strip doesn't highlight. Member view keeps today's behavior.
	$effect(() => {
		if (mode === 'admin' && onlyActivePages && !tabs.some((t) => t.key === tab)) tab = tabs[0].key;
	});

	let showCreatedBanner = $state(page.url.searchParams.get('created') === '1');

	/** Tab strip click. On a nicknamed group this also rewrites the address
	 * bar to that tab's clean URL (`/sfcc/carpool`), shallow, no navigation
	 * or reload, so a member can copy and share exactly what they're
	 * looking at. A group without a nickname keeps today's static URL. */
	function selectTab(key: Tab) {
		tab = key;
		const next = cleanTabUrl(new URL(window.location.href), data.group?.nickname, key);
		if (next) replaceState(lh(next), page.state);
	}
</script>

{#if data.gate}
	<GroupGuestGate
		groupName={data.gate.groupName}
		code={data.gate.code}
		targetSuffix={data.gate.targetSuffix}
		redirectTo={page.url.pathname + page.url.search}
	/>
{:else}
<main class="shell">
	<!-- `data.group!` throughout this block (never plain `data.group`): its
	     type is `GroupOut | undefined` purely to accommodate the `data.gate`
	     branch above, which this whole `<main>` never renders from. See
	     `groupTabs.ts`'s `assertUngated` doc comment. `assertUngated` itself
	     narrows the *script*'s own top-level declarations (`isAdmin`/`tab`
	     above) and every Tab component's own `data` below (each calls it
	     itself); it can't reach into markup nested inside a plain element
	     like this `<main>` the same way ({@const} narrowing doesn't cross an
	     element boundary), so this file's own template reads stay on the
	     equivalent `!`. -->
	<AppHeader title={data.group!.name} />

	{#if showCreatedBanner}
		<section class="card card--highlight">
			<p class="card-eyebrow">{m.groups_created({ name: data.group!.name })}</p>
			<div class="list-row"><span>{m.groups_join_code()}</span><span class="dim">{data.group!.join_code}</span></div>
			<p class="card-note">{m.groups_share_join_code()}</p>
			<div class="btn-row">
				<button
					type="button"
					class="btn btn-outline"
					onclick={() => {
						tab = 'members';
						showCreatedBanner = false;
					}}
				>
					{m.groups_invite_members()}
				</button>
				<a class="btn btn-outline" href={lh(`/groups/${data.group!.id}/admin/new-homework`)}>{m.groups_create_homework()}</a>
				<button type="button" class="btn btn-primary" onclick={() => (showCreatedBanner = false)}>
					{m.groups_view_group()}
				</button>
			</div>
		</section>
	{/if}

	{#if isAdmin}
		<RoleSwitch {mode} onSwitch={switchMode} />
	{/if}

	<!-- F38: `.tab-strip` keeps this one row on mobile (horizontal scroll)
	     instead of `.tabs`' own wrap, which pushed page content down by a
	     variable amount as tabs toggled on/off. -->
	<div class="tabs tab-strip" role="tablist">
		{#each tabs as t (t.key)}
			<button class="tab" class:active={tab === t.key} onclick={() => selectTab(t.key)}>{t.label}</button>
		{/each}
	</div>

	{#if tab === 'primary'}
		<HomeworkTab {data} {form} {mode} />
	{:else if tab === 'tracks'}
		<TracksTab {data} {form} {mode} />
	{:else if tab === 'weeklyNotes'}
		<WeeklyNotesTab {data} {form} {mode} />
	{:else if tab === 'members'}
		<MembersTab {data} {form} {mode} />
	{:else if tab === 'responsibilities'}
		<ResponsibilitiesTab {data} {form} {mode} />
	{:else if tab === 'carpool'}
		<CarpoolTab {data} {form} {mode} />
	{:else if tab === 'teams'}
		<TeamsTab {data} {form} {mode} />
	{:else}
		<AboutTab {data} {form} {mode} {onlyActivePages} onOnlyActivePagesChange={setOnlyActivePages} />
	{/if}
</main>
{/if}
