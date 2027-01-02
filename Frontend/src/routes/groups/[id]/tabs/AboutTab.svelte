<script lang="ts">
	import { tick } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { enhance } from '$app/forms';
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import EditableCard from '$lib/components/EditableCard.svelte';
	import { latestBlock } from '$lib/blocks/answers';
	import { movedId } from '$lib/blocks/blockOrder';
	import { pageWrite } from '$lib/blocks/pageWrite';
	import { withSubmitting } from '$lib/utils/enhance';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import type { GroupPage, PageAudience } from '$lib/server/backendTypes';
	import { WEEKDAY_LABELS, formatRehearsalSchedule } from '../rehearsalSchedule';
	import AddPage from './AddPage.svelte';
	import { assertUngated, computeAddablePages, computeGroupTabs, type GroupTabKey } from '../groupTabs';
	import type { SubmitFunction } from '@sveltejs/kit';
	import type { PageData, ActionData } from '../$types';

	let {
		data,
		form,
		mode,
		onOpenPage
	}: {
		data: PageData;
		form: ActionData;
		mode: 'member' | 'admin';
		onOpenPage: (key: GroupTabKey) => void;
	} = $props();
	// This tab only ever mounts from `+page.svelte`'s non-gate branch, so
	// `data.group`/`data.user` are always genuinely defined here: see
	// `groupTabs.ts`'s `assertUngated` doc comment for why they're typed
	// optional/nullable in `PageData` at all. A one-time check at mount, not
	// a reactive read of `data` (it never meaningfully changes afterward).
	// svelte-ignore state_referenced_locally
	assertUngated(data);

	// Info/About tab: the admin's description editor.
	let editingDescription = $state(false);
	// svelte-ignore state_referenced_locally
	const initialDescription = data.group.description ?? '';
	let descriptionDraft = $state(initialDescription);
	let savingDescription = $state(false);
	// Info/About tab: the admin's "Regular rehearsals" editor — a weekly
	// day+time (e.g. "Wednesdays at 7:00 PM") the Responsibilities tab's
	// "Next rehearsal" button anchors new dates to.
	let editingRehearsal = $state(false);
	// svelte-ignore state_referenced_locally
	const initialRehearsalWeekday = data.group.rehearsal_weekday !== null ? String(data.group.rehearsal_weekday) : '';
	// svelte-ignore state_referenced_locally
	const initialRehearsalTime = data.group.rehearsal_time ?? '';
	let rehearsalWeekdayDraft = $state(initialRehearsalWeekday);
	let rehearsalTimeDraft = $state(initialRehearsalTime);
	let savingRehearsal = $state(false);
	// Info/About tab: "Leave group" in-flight flag (the click-to-confirm
	// toggle itself lives in its `ConfirmButton`).
	let leavingGroup = $state(false);
	// Info/About tab: "Copy link" briefly confirms itself, same pattern as
	// elsewhere in this file for a one-shot action with no server round trip.
	let joinLinkCopied = $state(false);
	async function copyJoinLink() {
		// `data.group!`, not plain `data.group`: `assertUngated(data)` above
		// narrows it for this file's own top-level code, but not inside a
		// closure like this one (TS doesn't carry narrowing into a function
		// body that might run later). See `groupTabs.ts`'s `assertUngated`
		// doc comment.
		const link = `${page.url.origin}/join/${data.group!.join_code}`;
		try {
			await navigator.clipboard.writeText(link);
		} catch {
			// Clipboard access can be denied (permissions, non-secure
			// context) — nothing useful to recover into beyond not showing
			// a false "Copied!".
			return;
		}
		joinLinkCopied = true;
		setTimeout(() => (joinLinkCopied = false), 2000);
	}

	// Info/About tab (admin): "Start new season". `confirmingSeason` drives
	// the `ConfirmButton` so a successful reset can close it again;
	// `seasonConfirmName` is the typed group name that unlocks the submit
	// (the Backend re-checks it, this is just friction).
	let confirmingSeason = $state(false);
	let seasonConfirmName = $state('');
	let resettingSeason = $state(false);

	let removePassword = $state(false);
	let savingGuestSettings = $state(false);
	let savingNickname = $state(false);
	let savingPageSettings = $state(false);
	let removingPage = $state(false);
	let pagesCard = $state<HTMLElement>();

	// Backlog: Resources section — a stable link list, same click-to-reveal
	// add form + `EditableCard` inline-edit pattern as Weekly Notes. One
	// level flatter than that tab (no separate schedule concept), so it
	// lives right on the About tab instead of getting its own.
	let creatingGroupResource = $state(false);
	let editingGroupResourceId = $state<string | null>(null);
	let groupResourceLabelDraft = $state('');
	let groupResourceUrlDraft = $state('');
	let savingGroupResourceEdit = $state(false);

	// The pages that are on, in the strip's order, one row each.
	const pagesOn = $derived(computeGroupTabs(data));
	// Real two-way local state for who can open each page: a plain one-way
	// `selected={...}` was the actual bug behind "saving page settings reset
	// everything". With no `bind:`, a re-render (e.g. `savingPageSettings`
	// flipping) reapplies the DOM property straight from `data`, discarding
	// whatever the user had just picked.
	// svelte-ignore state_referenced_locally
	let audienceDraft = $state<Partial<Record<GroupPage, PageAudience>>>(
		Object.fromEntries(data.pageSettings.map((s) => [s.page, s.audience]))
	);

	// Custom pages, by id: one made after this tab opened has no draft yet.
	let customAudienceDraft = $state<Record<string, PageAudience>>({});
	let deletingPageId = $state<string | null>(null);
	let deletingPage = $state(false);
	// How many of people's answers go with it, as last heard.
	let deletingAnswers = $state(0);
	let deletePageError = $state<string | null>(null);
	let pageDeleted = $state(false);

	const submitDeletePage: SubmitFunction = (input) => {
		pageDeleted = false;
		const settle = pageWrite({
			busy: (v) => (deletingPage = v),
			error: (e) => (deletePageError = e),
			refreshOnFailure: true,
			atStake: (count) => {
				deletingAnswers = count;
				deletePageError = m.blocks_answers_grew();
			}
		})(input);
		return async (settled) => {
			if (settled.result.type === 'success') {
				// Not a plain reload: this visit may have started at the page's own
				// clean URL, which no longer opens anything. The address bar is
				// already on this tab.
				await goto(window.location.pathname + window.location.search, {
					replaceState: true,
					invalidateAll: true,
					noScroll: true,
					keepFocus: true
				});
				deletingPage = false;
				deletingPageId = null;
				pageDeleted = true;
				pagesCard?.focus({ preventScroll: true });
			} else if (typeof settle === 'function') await settle(settled);
		};
	};

	// Moving a custom page among the group's own ones. Built-in pages always
	// come first, in a fixed order.
	const customPageIds = $derived(data.customPages.map((p) => p.id));
	let movingPage = $state(false);
	let movePageError = $state<string | null>(null);
	/** The move just made, for screen readers. */
	let pageMoved = $state('');

	const submitMovePage: SubmitFunction = (input) => {
		const button = input.submitter;
		const { id = '', by } = button?.dataset ?? {};
		pageMoved = '';
		return pageWrite({
			busy: (v) => (movingPage = v),
			error: (e) => (movePageError = e),
			refreshOnFailure: true,
			done: async () => {
				pageMoved = m.blocks_moved({ position: customPageIds.indexOf(id) + 1, count: customPageIds.length });
				// The pressed button moved along with its row. At either end it is
				// disabled, so its twin takes the focus.
				await tick();
				const other = by === '1' ? '-1' : '1';
				const find = (dir?: string) =>
					pagesCard?.querySelector<HTMLElement>(`[data-id="${id}"][data-by="${dir}"]:not(:disabled)`);
				(find(by) ?? find(other))?.focus();
			}
		})(input);
	};

	const submitRemovePage: SubmitFunction = () => {
		removingPage = true;
		return async ({ result, update }) => {
			await update({ reset: false });
			removingPage = false;
			// The pressed button went away with its row, so keep the keyboard
			// user's place in this card.
			if (result.type === 'success') pagesCard?.focus({ preventScroll: true });
		};
	};
</script>

<div class="content-narrow">
{#if mode === 'admin'}
	<section class="card">
		<p class="card-eyebrow">{m.groups_invite_members()}</p>
		<div class="list-row"><span>{m.groups_join_code()}</span><span class="dim">{data.group.join_code}</span></div>
		<!-- Same copy row as the member view's below. The short `/<nickname>`
		     link already shows in the nickname card, so it isn't repeated. -->
		<div class="list-row">
			<span>{m.groups_join_link()}</span>
			<button type="button" class="text-link" onclick={() => copyJoinLink()}>
				{joinLinkCopied ? m.groups_copied() : m.groups_copy_link()}
			</button>
		</div>
	</section>

	<section class="card">
		<p class="card-eyebrow">{m.groups_description()}</p>
		<p class="card-note">{m.groups_description_note()}</p>
		{#if editingDescription}
			<form
				method="POST"
				action="?/updateDescription"
				use:enhance={withSubmitting((v) => (savingDescription = v), () => (editingDescription = false))}
			>
				<label class="field">
					<span>{m.groups_description()}</span>
					<textarea
						name="description"
						bind:value={descriptionDraft}
						rows="4"
						placeholder={m.groups_description_placeholder()}
					></textarea>
				</label>
				{#if form?.form === 'description' && form?.error}
					<p class="error">{form.error}</p>
				{/if}
				<div class="btn-row">
					<button type="button" class="btn btn-outline" onclick={() => (editingDescription = false)}>
						{m.action_cancel()}
					</button>
					<button class="btn btn-primary" type="submit" disabled={savingDescription}>
						{savingDescription ? m.reset_password_saving() : m.action_save()}
					</button>
				</div>
			</form>
		{:else}
			{#if data.group.description}
				<p class="card-meta body">{data.group.description}</p>
			{:else}
				<p class="card-note">{m.groups_no_description()}</p>
			{/if}
			<button
				type="button"
				class="text-link"
				onclick={() => {
					descriptionDraft = data.group.description ?? '';
					editingDescription = true;
				}}
			>
				{data.group.description ? m.groups_edit_description() : m.groups_add_description()}
			</button>
		{/if}
	</section>

	<section class="card">
		<p class="card-eyebrow">{m.groups_rehearsals()}</p>
		<p class="card-note">
			{m.groups_rehearsals_note()}
		</p>
		{#if editingRehearsal}
			<form
				method="POST"
				action="?/updateRehearsalSchedule"
				use:enhance={withSubmitting((v) => (savingRehearsal = v), () => (editingRehearsal = false))}
			>
				<label class="field">
					<span>{m.groups_day()}</span>
					<select name="weekday" bind:value={rehearsalWeekdayDraft}>
						<option value="">{m.groups_no_regular_rehearsal()}</option>
						{#each WEEKDAY_LABELS as label, i (i)}
							<option value={String(i)}>{label()}</option>
						{/each}
					</select>
				</label>
				{#if rehearsalWeekdayDraft !== ''}
					<label class="field">
						<span>{m.groups_time()}</span>
						<input type="time" name="time" bind:value={rehearsalTimeDraft} required />
					</label>
				{/if}
				{#if form?.form === 'rehearsalSchedule' && form?.error}
					<p class="error">{form.error}</p>
				{/if}
				<div class="btn-row">
					<button type="button" class="btn btn-outline" onclick={() => (editingRehearsal = false)}>
						{m.action_cancel()}
					</button>
					<button class="btn btn-primary" type="submit" disabled={savingRehearsal}>
						{savingRehearsal ? m.reset_password_saving() : m.action_save()}
					</button>
				</div>
			</form>
		{:else}
			{#if data.group.rehearsal_weekday !== null && data.group.rehearsal_time !== null}
				<p class="card-meta">{formatRehearsalSchedule(data.group.rehearsal_weekday, data.group.rehearsal_time)}</p>
			{:else}
				<p class="card-note">{m.groups_no_regular_rehearsal_set()}</p>
			{/if}
			<button
				type="button"
				class="text-link"
				onclick={() => {
					rehearsalWeekdayDraft = data.group.rehearsal_weekday !== null ? String(data.group.rehearsal_weekday) : '';
					rehearsalTimeDraft = data.group.rehearsal_time ?? '';
					editingRehearsal = true;
				}}
			>
				{data.group.rehearsal_weekday !== null ? m.drawer_edit() : m.groups_set_regular_rehearsal()}
			</button>
		{/if}
	</section>

	{#if data.groupResourcesEnabled}
		<section class="card">
			<p class="card-eyebrow">{m.groups_resources()}</p>
			<p class="card-note">{m.groups_resources_note()}</p>

			{#if data.groupResources.length === 0 && !creatingGroupResource}
				<p class="card-note">{m.groups_resources_none()}</p>
			{/if}

			{#each data.groupResources as r (r.id)}
				{#if editingGroupResourceId === r.id}
					<EditableCard
						saveAction="?/updateGroupResource"
						deleteAction="?/deleteGroupResource"
						idName="resourceId"
						idValue={r.id}
						bind:saving={savingGroupResourceEdit}
						error={form?.form === 'editGroupResource' && form?.error}
						deleteLabel={m.groups_resources_delete()}
						deleteConfirmLabel={m.groups_resources_delete_confirm()}
						onCancel={() => (editingGroupResourceId = null)}
					>
						{#snippet fields()}
							<label class="field">
								<span>{m.groups_resources_label_field()}</span>
								<input name="label" bind:value={groupResourceLabelDraft} required />
							</label>
							<label class="field">
								<span>{m.groups_resources_url_field()}</span>
								<input type="url" name="url" bind:value={groupResourceUrlDraft} required />
							</label>
						{/snippet}
					</EditableCard>
				{:else}
					<div class="list-row">
						<a class="text-link" href={r.url} target="_blank" rel="noopener noreferrer">{r.label}</a>
						<button
							type="button"
							class="text-link"
							onclick={() => {
								groupResourceLabelDraft = r.label;
								groupResourceUrlDraft = r.url;
								editingGroupResourceId = r.id;
							}}
						>
							{m.drawer_edit()}
						</button>
					</div>
				{/if}
			{/each}

			{#if creatingGroupResource}
				<form
					method="POST"
					action="?/createGroupResource"
					use:enhance={withSubmitting((v) => (creatingGroupResource = v), () => (creatingGroupResource = false))}
				>
					<label class="field">
						<span>{m.groups_resources_label_field()}</span>
						<input name="label" placeholder={m.groups_resources_label_placeholder()} required />
					</label>
					<label class="field">
						<span>{m.groups_resources_url_field()}</span>
						<input type="url" name="url" placeholder="https://…" required />
					</label>
					{#if form?.form === 'createGroupResource' && form?.error}
						<p class="error">{form.error}</p>
					{/if}
					<div class="btn-row">
						<button type="button" class="btn btn-outline" onclick={() => (creatingGroupResource = false)}>
							{m.action_cancel()}
						</button>
						<button class="btn btn-primary" type="submit">{m.groups_resources_add()}</button>
					</div>
				</form>
			{:else}
				<button type="button" class="text-link" onclick={() => (creatingGroupResource = true)}>
					{m.groups_resources_add()}
				</button>
			{/if}
		</section>
	{/if}

	<section class="card">
		<p class="card-eyebrow">{m.groups_guest_access()}</p>
		<p class="card-note">
			{m.groups_guest_access_note()}
		</p>
		<form
			method="POST"
			action="?/updateGuestSettings"
			use:enhance={withSubmitting((v) => (savingGuestSettings = v), () => (removePassword = false))}
		>
			<label class="field">
				<span>{data.group.has_guest_password ? m.groups_change_password() : m.groups_set_password()}</span>
				<input
					type="password"
					name="guestPassword"
					placeholder={data.group.has_guest_password ? m.groups_leave_blank_keep() : m.groups_leave_blank_none()}
				/>
			</label>
			{#if data.group.has_guest_password}
				<label class="checkline">
					<input type="checkbox" name="removePassword" bind:checked={removePassword} />
					<span>{m.groups_remove_password_entirely()}</span>
				</label>
			{/if}

			{#if form?.form === 'guestSettings' && form?.error}
				<p class="error">{form.error}</p>
			{/if}
			{#if form?.form === 'guestSettings' && form?.success}
				<p class="success">{m.groups_saved()}</p>
			{/if}

			<button class="btn btn-primary btn-block" type="submit" disabled={savingGuestSettings}>
				{savingGuestSettings ? m.reset_password_saving() : m.groups_save_password()}
			</button>
		</form>
	</section>

	<!-- Clean URL nickname (`/sfcc`). Validation is the Backend's; its
	     message comes back as `form.error`. A successful save redirects
	     (see `actions/group.ts`'s `updateNickname`), so there's no
	     `form.success` branch here: the card itself shows the new link. -->
	<section class="card">
		<p class="card-eyebrow">{m.groups_nickname_title()}</p>
		<p class="card-note">{m.groups_nickname_note()}</p>
		{#if data.group.nickname}
			<div class="list-row">
				<span>{m.groups_nickname_current()}</span>
				<a class="dim" href={lh(`/${data.group.nickname}`)}>{page.url.host}/{data.group.nickname}</a>
			</div>
		{/if}
		<form method="POST" action="?/updateNickname" use:enhance={withSubmitting((v) => (savingNickname = v))}>
			<label class="field">
				<span>{m.groups_nickname_label()}</span>
				<input
					type="text"
					name="nickname"
					value={form?.form === 'nickname' && 'nickname' in form ? form.nickname : (data.group.nickname ?? '')}
					placeholder={m.groups_nickname_placeholder()}
					autocapitalize="none"
					autocomplete="off"
					spellcheck="false"
					maxlength="40"
				/>
			</label>
			<p class="card-note">{m.groups_nickname_clear_hint()}</p>
			{#if form?.form === 'nickname' && form?.error}
				<p class="error">{form.error}</p>
			{/if}
			<button class="btn btn-primary btn-block" type="submit" disabled={savingNickname}>
				{savingNickname ? m.reset_password_saving() : m.groups_nickname_save()}
			</button>
		</form>
	</section>

	<section class="card" tabindex="-1" aria-labelledby="pages-card-title" bind:this={pagesCard}>
		<p class="card-eyebrow" id="pages-card-title">{m.groups_pages_title()}</p>
		<p class="card-note">{m.groups_pages_note()}</p>
		<form
			method="POST"
			action="?/updatePageSettings"
			use:enhance={() => {
				savingPageSettings = true;
				return async ({ update }) => {
					savingPageSettings = false;
					// SvelteKit's default `update()` calls the native
					// `form.reset()` on success — fine for a one-shot
					// "type something, submit, clear it" form, but wrong
					// here: this form stays visible after saving, and a
					// native reset snaps every select back to its
					// bare-markup default (the first option)
					// since `bind:` values aren't written as literal
					// `selected` attributes. The real `audienceDraft`
					// state (and the actual saved data) is untouched either way:
					// this was a purely visual "my choices reset" bug.
					// `reset: false` is SvelteKit's own escape hatch for it.
					await update({ reset: false });
				};
			}}
		>
			{#snippet audienceOptions()}
				<option value="members">{m.groups_members_only()}</option>
				<option value="everyone">{m.groups_everyone_guests_too()}</option>
			{/snippet}
			{#snippet moveButton(id: string, by: -1 | 1, label: string, icon: string)}
				{@const order = movedId(customPageIds, id, by)}
				<button
					type="submit"
					form="reorder-custom-pages"
					class="piece-action piece-action--sm"
					name="pageIds"
					value={order?.join(',')}
					data-id={id}
					data-by={by}
					disabled={!order || movingPage}
					aria-label={label}
					title={label}
				>
					<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
						<path d={icon} />
					</svg>
				</button>
			{/snippet}
			{#each pagesOn as p (p.key)}
				{#if 'customPage' in p}
					{@const custom = p.customPage}
					<div class="page-setting-row">
						<div class="page-name">
							<span>{p.label}</span>
							{#if customPageIds.length > 1}
								{@render moveButton(custom.id, -1, m.blocks_move_up({ block: p.label }), 'M12 19V5M6 11l6-6 6 6')}
								{@render moveButton(custom.id, 1, m.blocks_move_down({ block: p.label }), 'M12 5v14M6 13l6 6 6-6')}
							{/if}
						</div>
						<select
							name="custom_audience_{custom.id}"
							aria-label={m.groups_page_audience_label({ page: p.label })}
							bind:value={
								() => customAudienceDraft[custom.id] ?? custom.audience, (v) => (customAudienceDraft[custom.id] = v)
							}
						>
							{@render audienceOptions()}
						</select>
						<button
							type="button"
							class="text-link text-link--danger"
							aria-label={m.custom_page_delete_label({ page: p.label })}
							aria-expanded={deletingPageId === custom.id}
							onclick={() => {
								deletePageError = null;
								deletingAnswers = custom.blocks.reduce((sum, b) => sum + latestBlock(b).response_count, 0);
								deletingPageId = deletingPageId === custom.id ? null : custom.id;
							}}>{m.groups_delete()}</button
						>
					</div>
					{#if deletingPageId === custom.id}
						<div class="delete-page">
							<p class="error" aria-live="polite">
								{m.custom_page_delete_confirm({ page: p.label })}
								{#if deletingAnswers}{m.blocks_answers_lost({ count: deletingAnswers })}{/if}
							</p>
							<div class="btn-row">
								<button type="button" class="btn btn-outline" onclick={() => (deletingPageId = null)}>
									{m.action_cancel()}
								</button>
								<button
									type="submit"
									form="delete-custom-page"
									class="btn btn-danger"
									name="pageId"
									value={custom.id}
									disabled={deletingPage}>{m.custom_page_delete_yes()}</button
								>
							</div>
						</div>
					{/if}
				{:else}
				<div class="page-setting-row">
					<span>{p.label}</span>
					<select
						name="audience_{p.page}"
						aria-label={m.groups_page_audience_label({ page: p.label })}
						bind:value={() => audienceDraft[p.page] ?? 'members', (v) => (audienceDraft[p.page] = v)}
					>
						{@render audienceOptions()}
					</select>
					<!-- About has no Remove: these settings live there. -->
					{#if p.page !== 'about'}
						<button
							type="submit"
							form="remove-page"
							class="text-link text-link--danger"
							name="page"
							value={p.page}
							aria-label={m.groups_page_remove_label({ page: p.label })}
							disabled={removingPage}>{m.groups_page_remove()}</button
						>
					{/if}
				</div>
				{/if}
			{/each}

			{#if form?.form === 'pageSettings' && form?.error}
				<p class="error">{form.error}</p>
			{/if}
			{#if form?.form === 'pageSettings' && form?.success}
				<p class="success">{m.groups_saved()}</p>
			{/if}

			<button class="btn btn-primary btn-block" type="submit" disabled={savingPageSettings}>
				{savingPageSettings ? m.reset_password_saving() : m.groups_save_page_settings()}
			</button>
		</form>

		<AddPage addable={computeAddablePages(data)} onOpen={onOpenPage} />

		<!-- Its buttons are in the rows above, tied in by `form="remove-page"`:
		     a form can't nest, and removing must not submit unsaved audiences. -->
		<form id="remove-page" method="POST" action="?/removePage" use:enhance={submitRemovePage}></form>
		<!-- Same trick for deleting a custom page. -->
		<form id="delete-custom-page" method="POST" action="?/deleteCustomPage" use:enhance={submitDeletePage}>
			<input type="hidden" name="removeResponses" value={deletingAnswers} />
		</form>
		<!-- And for moving one. -->
		<form id="reorder-custom-pages" method="POST" action="?/reorderCustomPages" use:enhance={submitMovePage}></form>
		<p class="moved" aria-live="polite">{pageMoved}</p>
		{#if movePageError}
			<p class="error" role="alert">{movePageError}</p>
		{/if}
		{#if deletePageError}
			<p class="error" role="alert">{deletePageError}</p>
		{/if}
		{#if pageDeleted}
			<p class="success" role="status">{m.custom_page_deleted()}</p>
		{/if}
		{#if form?.form === 'removePage' && form?.error}
			<p class="error" role="alert">{form.error}</p>
		{/if}
		{#if form?.form === 'removePage' && form?.success}
			<p class="success" role="status">{m.groups_page_removed()}</p>
		{/if}
	</section>

	<!-- Danger zone, kept last on purpose. Every category but "archive
	     pieces" is a permanent delete (see Backend `app/services/season.py`),
	     so the confirm step spells that out and won't submit until the
	     group's exact name is typed. -->
	<section class="card danger-zone">
		<p class="card-eyebrow danger-eyebrow">{m.groups_season_title()}</p>
		<p class="card-note">{m.groups_season_note()}</p>
		{#if form?.form === 'seasonReset' && form && 'counts' in form && form.counts}
			{@const c = form.counts}
			<p class="success">{m.groups_season_done()}</p>
			<ul class="season-counts">
				{#if c.homework !== null}<li>{m.groups_season_count_homework({ count: c.homework })}</li>{/if}
				{#if c.carpool !== null}
					<li>{m.groups_season_count_carpool({ events: c.carpool.events, posts: c.carpool.posts })}</li>
				{/if}
				{#if c.weekly_notes !== null}<li>{m.groups_season_count_weekly_notes({ count: c.weekly_notes })}</li>{/if}
				{#if c.responsibilities !== null}
					<li>
						{m.groups_season_count_responsibilities({
							dates: c.responsibilities.dates,
							signups: c.responsibilities.signups
						})}
					</li>
				{/if}
				{#if c.team_signups !== null}<li>{m.groups_season_count_team_signups({ count: c.team_signups })}</li>{/if}
				{#if c.archived_pieces !== null}<li>{m.groups_season_count_archived({ count: c.archived_pieces })}</li>{/if}
			</ul>
		{/if}
		<ConfirmButton bind:confirming={confirmingSeason}>
			{#snippet trigger(start)}
				<button
					type="button"
					class="btn btn-danger btn-block"
					onclick={() => {
						seasonConfirmName = '';
						start();
					}}
				>
					{m.groups_season_start()}
				</button>
			{/snippet}
			{#snippet confirm(cancel)}
				<form
					method="POST"
					action="?/seasonReset"
					use:enhance={() => {
						resettingSeason = true;
						return async ({ result, update }) => {
							resettingSeason = false;
							// Close the confirm step only on success; a failed
							// submit stays open with its error, same as
							// `ConfirmButton`'s own convention.
							if (result.type === 'success') confirmingSeason = false;
							await update();
						};
					}}
				>
					<p class="card-note">{m.groups_season_choose()}</p>
					<label class="checkline"><input type="checkbox" name="homework" checked /><span>{m.groups_season_homework()}</span></label>
					<label class="checkline"><input type="checkbox" name="carpool" checked /><span>{m.groups_season_carpool()}</span></label>
					<label class="checkline"><input type="checkbox" name="weekly_notes" checked /><span>{m.groups_season_weekly_notes()}</span></label>
					<label class="checkline"><input type="checkbox" name="responsibilities" checked /><span>{m.groups_season_responsibilities()}</span></label>
					<label class="checkline"><input type="checkbox" name="team_signups" checked /><span>{m.groups_season_team_signups()}</span></label>
					<label class="checkline"><input type="checkbox" name="archive_pieces" /><span>{m.groups_season_archive_pieces()}</span></label>
					<p class="card-note">{m.groups_season_keeps()}</p>
					<p class="error">{m.groups_season_warning()}</p>
					<label class="field">
						<span>{m.groups_season_type_name({ name: data.group.name })}</span>
						<input name="confirmGroupName" bind:value={seasonConfirmName} autocomplete="off" spellcheck="false" />
					</label>
					{#if form?.form === 'seasonReset' && form?.error}
						<p class="error">{form.error}</p>
					{/if}
					<div class="btn-row">
						<button type="button" class="btn btn-outline" onclick={cancel} disabled={resettingSeason}>
							{m.action_cancel()}
						</button>
						<button
							type="submit"
							class="btn btn-danger"
							disabled={resettingSeason || seasonConfirmName !== data.group.name}
						>
							{resettingSeason ? m.groups_season_resetting() : m.groups_season_confirm()}
						</button>
					</div>
				</form>
			{/snippet}
		</ConfirmButton>
	</section>
{:else}
	<section class="card">
		<p class="card-eyebrow">{m.groups_about_tab_title()}</p>

		{#if data.group.description}
			<p class="card-meta body">{data.group.description}</p>
		{/if}

		{#if data.group.rehearsal_weekday !== null && data.group.rehearsal_time !== null}
			<div class="list-row">
				<span>{m.groups_rehearsals()}</span>
				<span class="dim">{formatRehearsalSchedule(data.group.rehearsal_weekday, data.group.rehearsal_time)}</span>
			</div>
		{/if}

		{#if data.groupResourcesEnabled && data.groupResources.length > 0}
			<p class="card-eyebrow">{m.groups_resources()}</p>
			{#each data.groupResources as r (r.id)}
				<div class="list-row">
					<a class="text-link" href={r.url} target="_blank" rel="noopener noreferrer">{r.label}</a>
				</div>
			{/each}
		{/if}

		<p class="card-meta">
			{data.tracks.length === 1 ? m.groups_tracks_shared_one({ count: data.tracks.length }) : m.groups_tracks_shared_other({ count: data.tracks.length })} ·
			{data.homework.length === 1 ? m.groups_assignments_active_one({ count: data.homework.length }) : m.groups_assignments_active_other({ count: data.homework.length })}
		</p>
		<div class="list-row">
			<span>{m.groups_join_code()}</span>
			<span class="dim">{data.group.join_code}</span>
		</div>
		<div class="list-row">
			<span>{m.groups_join_link()}</span>
			<button type="button" class="text-link" onclick={() => copyJoinLink()}>
				{joinLinkCopied ? m.groups_copied() : m.groups_copy_link()}
			</button>
		</div>
	</section>

	<section class="card">
		<ConfirmButton>
			{#snippet trigger(start)}
				<button type="button" class="btn btn-outline btn-block" onclick={start}>
					{m.groups_leave_group()}
				</button>
			{/snippet}
			{#snippet confirm(cancel)}
				<p class="card-eyebrow">{m.groups_leave_confirm({ name: data.group.name })}</p>
				<p class="card-note">
					{m.groups_leave_note()}
				</p>
				{#if form?.form === 'leaveGroup' && form?.error}
					<p class="error">{form.error}</p>
				{/if}
				<div class="btn-row">
					<button type="button" class="btn btn-outline" onclick={cancel} disabled={leavingGroup}>
						{m.action_cancel()}
					</button>
					<form
						method="POST"
						action="?/leaveGroup"
						use:enhance={withSubmitting((v) => (leavingGroup = v))}
					>
						<button type="submit" class="btn btn-danger" disabled={leavingGroup}>
							{leavingGroup ? m.groups_leaving() : m.groups_yes_leave()}
						</button>
					</form>
				</div>
			{/snippet}
		</ConfirmButton>
	</section>
{/if}
</div>

<style>
	.body {
		color: var(--text);
	}

	/* Fixed last column, so the selects line up on About's row too, which
	   has no Remove. */
	.page-setting-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto 4rem;
		align-items: center;
		gap: 0.35rem 0.75rem;
		padding: 0.35rem 0;
	}

	.page-name {
		display: flex;
		align-items: center;
		gap: 0.35rem;
	}

	.page-name span {
		flex: 0 1 auto;
		min-width: 0;
		margin-right: auto;
		overflow-wrap: anywhere;
	}

	.page-name .piece-action:disabled {
		opacity: 0.35;
		cursor: default;
	}

	/* Read out, not shown: the page visibly moved. */
	.moved {
		position: absolute;
		width: 1px;
		height: 1px;
		margin: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}

	.delete-page {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding-bottom: 0.5rem;
	}

	.page-setting-row .text-link {
		justify-self: end;
	}

	@media (max-width: 30rem) {
		.page-setting-row {
			grid-template-columns: minmax(0, 1fr) auto;
		}

		.page-setting-row select {
			grid-area: 2 / 1 / 3 / -1;
		}
	}

	.danger-zone {
		border-color: color-mix(in srgb, var(--danger) 45%, var(--border) 55%);
	}

	.danger-eyebrow {
		color: var(--danger);
	}

	.season-counts {
		margin: 0.25rem 0 0.5rem;
		padding-left: 1.1rem;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}
</style>
