<script lang="ts">
	import { tick } from 'svelte';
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
	import { computeGroupTabs, pickInitialTab, type GroupTabKey } from './groupTabs';
	import '$lib/styles/shell.css';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import { deLocalizeHref } from '$lib/paraglide/runtime';
	import { cleanTabUrl, memberTabFromPath, segmentFromPath } from '$lib/cleanUrls';
	import { customTabKey } from '$lib/pageTabs';
	import BlockStack from '$lib/blocks/BlockStack.svelte';
	import PageEditor from '$lib/blocks/PageEditor.svelte';
	import { isPastDueDate } from '$lib/utils/dates';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	// Every tab switches with local `$state` (zero navigation), see
	// `groupTabs.ts`.
	type Tab = GroupTabKey;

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

	// The pages that are on, the same list in member and admin view. See
	// `groupTabs.ts`.
	const tabs = $derived(data.gate ? [] : computeGroupTabs(data));
	const hasActiveHomework = $derived(data.homework.some((hw) => hw.due_date === null || !isPastDueDate(hw.due_date)));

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
	// segment, or a custom page's slug, is read back from it. An explicit
	// `?tab=` still wins.
	const cleanPath = deLocalizeHref(page.url.pathname);
	const requestedTab =
		page.url.searchParams.get('tab') ?? memberTabFromPath(cleanPath) ?? segmentFromPath(cleanPath);
	// The initial tab only: later tab changes are the strip's own clicks.
	// svelte-ignore state_referenced_locally
	let tab = $state<Tab>(
		data.gate
			? 'tracks'
			: pickInitialTab(
					requestedTab,
					tabs.map((t) => t.key),
					hasActiveHomework
				)
	);

	// The public demo's admin preview can't write, so there it's only to read.
	const answerTarget = $derived(
		page.data.demoPreviewJoinCode && page.data.demoPreviewJoinCode === data.group?.join_code
			? null
			: { url: `/groups/${data.group?.id}/block-responses` }
	);
	const customPage = $derived(data.customPages.find((p) => customTabKey(p.slug) === tab));

	// The open tab can drop out of the strip later: its page was removed, here
	// or by another admin. Land where a fresh visit would.
	$effect(() => {
		const visible = tabs.map((t) => t.key);
		if (!data.gate && !visible.includes(tab)) tab = pickInitialTab(null, visible, hasActiveHomework);
	});

	/** Tab strip click. On a nicknamed group this also rewrites the address
	 * bar to that tab's clean URL (`/sfcc/carpool`), shallow, no navigation
	 * or reload, so a member can copy and share exactly what they're
	 * looking at. A group without a nickname keeps today's static URL. */
	function selectTab(key: Tab) {
		tab = key;
		const next = cleanTabUrl(new URL(window.location.href), data.group?.nickname, key);
		if (next) replaceState(lh(next), page.state);
	}

	/** For a page just made in the About tab, which goes away with this. */
	async function openPage(key: Tab) {
		selectTab(key);
		await tick();
		// Also scrolls the new tab into view.
		document.querySelector<HTMLElement>('.tab-strip .tab.active')?.focus();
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

	{#if isAdmin}
		<RoleSwitch {mode} onSwitch={switchMode} />
	{/if}

	<!-- F38: `.tab-strip` keeps this one row on mobile (horizontal scroll)
	     instead of `.tabs`' own wrap, which pushed page content down by a
	     variable amount as tabs toggled on/off. -->
	<div class="tabs tab-strip" role="tablist">
		{#each tabs as t (t.key)}
			<button
				type="button"
				class="tab"
				class:active={tab === t.key}
				role="tab"
				aria-selected={tab === t.key}
				onclick={() => selectTab(t.key)}>{t.label}</button
			>
		{/each}
	</div>

	{#if customPage}
		{#if isAdmin && mode === 'admin'}
			{#key customPage.id}
				<PageEditor page={customPage} target={answerTarget} />
			{/key}
		{:else}
			<BlockStack page={customPage} target={answerTarget} />
		{/if}
	{:else if tab === 'primary'}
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
		<AboutTab {data} {form} {mode} onOpenPage={openPage} />
	{/if}
</main>
{/if}
