<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { m } from '$lib/paraglide/messages';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { customTabKey } from '$lib/pageTabs';
	import { pageWrite } from '$lib/blocks/pageWrite';
	import type { AddablePage, GroupTabEntry, GroupTabKey } from './groupTabs';

	/** The group page's tab strip, ending in an "Add page" menu when `canAdd`
	 * (admin view only, the caller decides): the built-in pages that are off,
	 * then a blank page, which asks for a title first. */
	let {
		tabs,
		active,
		canAdd,
		addable,
		error,
		onSelect
	}: {
		tabs: GroupTabEntry[];
		active: GroupTabKey;
		canAdd: boolean;
		addable: AddablePage[];
		/** Why the last "Add page" failed, if it did. */
		error?: string;
		onSelect: (key: GroupTabKey) => void;
	} = $props();

	let root: HTMLElement;
	let trigger = $state<HTMLButtonElement>();
	let menu = $state<HTMLElement>();
	let open = $state(false);
	let adding = $state(false);
	let menuLeft = $state(0);
	let naming = $state(false);
	let titleInput = $state<HTMLInputElement>();
	let createError = $state<string | null>(null);

	const menuItems = () => [...(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];

	async function openMenu(focus: 'first' | 'last' = 'first') {
		open = true;
		await tick();
		if (!trigger || !menu) return;
		// The menu sits outside the strip, which scrolls sideways and would
		// clip it, so line it up with the button here.
		const box = root.getBoundingClientRect();
		const wanted = trigger.getBoundingClientRect().left - box.left;
		menuLeft = Math.max(0, Math.min(wanted, box.width - menu.offsetWidth));
		menuItems().at(focus === 'first' ? 0 : -1)?.focus();
	}

	function closeMenu(refocus = false) {
		open = false;
		if (refocus) trigger?.focus();
	}

	function onTriggerKeydown(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		void openMenu(e.key === 'ArrowDown' ? 'first' : 'last');
	}

	function onMenuKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			closeMenu(true);
			return;
		}
		const items = menuItems();
		const at = items.indexOf(document.activeElement as HTMLButtonElement);
		let next: number;
		if (e.key === 'ArrowDown') next = (at + 1) % items.length;
		else if (e.key === 'ArrowUp') next = (at - 1 + items.length) % items.length;
		else if (e.key === 'Home') next = 0;
		else if (e.key === 'End') next = items.length - 1;
		else return;
		e.preventDefault();
		items[next]?.focus();
	}

	function onFocusOut(e: FocusEvent) {
		const to = e.relatedTarget as Node | null;
		if (to && !menu?.contains(to) && to !== trigger) closeMenu();
	}

	async function openAdded(key: GroupTabKey) {
		onSelect(key);
		await tick();
		// Also scrolls the new tab into view.
		root.querySelector<HTMLElement>('.tab.active')?.focus();
	}

	async function startNaming() {
		closeMenu();
		createError = null;
		naming = true;
		await tick();
		titleInput?.focus();
	}

	function stopNaming() {
		naming = false;
		trigger?.focus();
	}

	const submitCreate: SubmitFunction = (input) => {
		if (adding) return input.cancel();
		let slug = '';
		const settle = pageWrite({
			busy: (v) => (adding = v),
			error: (e) => (createError = e),
			done: () => {
				naming = false;
				return openAdded(customTabKey(slug));
			}
		})(input);
		return async (settled) => {
			if (settled.result.type === 'success') slug = String(settled.result.data?.slug ?? '');
			if (typeof settle === 'function') await settle(settled);
		};
	};

	const submitAdd: SubmitFunction = ({ formData, cancel }) => {
		if (adding) return cancel();
		const added = addable.find((p) => p.page === formData.get('page'));
		adding = true;
		return async ({ result, update }) => {
			await update();
			adding = false;
			closeMenu(result.type !== 'success');
			if (result.type !== 'success' || !added) return;
			await openAdded(added.key);
		};
	};
</script>

<svelte:window
	onpointerdown={(e) => {
		if (open && !menu?.contains(e.target as Node) && !trigger?.contains(e.target as Node)) closeMenu();
	}}
/>

<div class="strip" bind:this={root}>
	<!-- F38: `.tab-strip` keeps this one row on mobile (horizontal scroll)
	     instead of `.tabs`' own wrap, which pushed page content down by a
	     variable amount as tabs toggled on/off. -->
	<div class="tabs tab-strip">
		<div class="tab-list" role="tablist">
			{#each tabs as t (t.key)}
				<button
					type="button"
					class="tab"
					class:active={active === t.key}
					role="tab"
					aria-selected={active === t.key}
					onclick={() => onSelect(t.key)}>{t.label}</button
				>
			{/each}
		</div>
		{#if canAdd}
			<button
				type="button"
				class="tab add-page"
				bind:this={trigger}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-controls={open ? 'add-page-menu' : undefined}
				onclick={() => (open ? closeMenu() : openMenu())}
				onkeydown={onTriggerKeydown}
			>
				<span aria-hidden="true">+</span>
				{m.groups_add_page()}
			</button>
		{/if}
	</div>

	{#if open && canAdd}
		<form method="POST" action="?/addPage" use:enhance={submitAdd}>
			<div
				class="menu"
				id="add-page-menu"
				role="menu"
				tabindex="-1"
				aria-label={m.groups_add_page()}
				aria-busy={adding}
				style:left="{menuLeft}px"
				bind:this={menu}
				onkeydown={onMenuKeydown}
				onfocusout={onFocusOut}
			>
				{#each addable as p (p.page)}
					<button
						type="submit"
						role="menuitem"
						tabindex="-1"
						name="page"
						value={p.page}
						aria-labelledby="add-page-{p.page}"
						aria-describedby="add-page-{p.page}-desc"
					>
						<span class="menu-name" id="add-page-{p.page}">{p.label}</span>
						<span class="menu-desc" id="add-page-{p.page}-desc">{p.description}</span>
					</button>
				{/each}
				<button
					type="button"
					role="menuitem"
					tabindex="-1"
					aria-labelledby="add-page-blank"
					aria-describedby="add-page-blank-desc"
					onclick={startNaming}
				>
					<span class="menu-name" id="add-page-blank">{m.groups_add_page_blank()}</span>
					<span class="menu-desc" id="add-page-blank-desc">{m.groups_add_page_blank_desc()}</span>
				</button>
			</div>
		</form>
	{/if}

	{#if naming && canAdd}
		<form class="card naming" method="POST" action="?/createCustomPage" use:enhance={submitCreate}>
			<label class="field">
				<span>{m.custom_page_title_field()}</span>
				<input
					name="title"
					required
					maxlength="60"
					placeholder={m.custom_page_title_placeholder()}
					bind:this={titleInput}
					onkeydown={(e) => {
						if (e.key === 'Escape') stopNaming();
					}}
				/>
			</label>
			{#if createError}
				<p class="error" role="alert">{createError}</p>
			{/if}
			<div class="btn-row">
				<button type="button" class="btn btn-outline" onclick={stopNaming}>{m.action_cancel()}</button>
				<button type="submit" class="btn btn-primary" disabled={adding}>{m.custom_page_create()}</button>
			</div>
		</form>
	{/if}

	{#if error}
		<p class="error" role="alert">{error}</p>
	{/if}
</div>

<style>
	.strip {
		position: relative;
	}

	.tab-list {
		display: contents;
	}

	.add-page {
		gap: 0.3rem;
		border-style: dashed;
		color: var(--accent);
	}

	.naming {
		max-width: 26rem;
		margin-top: 0.75rem;
	}

	.menu {
		position: absolute;
		top: 100%;
		z-index: 20;
		box-sizing: border-box;
		width: min(22rem, 100%);
		margin-top: 0.35rem;
		padding: 0.35rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface);
		box-shadow: var(--shadow);
	}

	.menu button {
		display: block;
		width: 100%;
		padding: 0.55rem 0.65rem;
		border: none;
		border-radius: var(--radius-md);
		background: none;
		color: var(--text);
		font: inherit;
		text-align: left;
		cursor: pointer;
	}

	.menu button:hover,
	.menu button:focus-visible {
		background: var(--surface-2);
	}

	.menu button:focus-visible {
		outline: 2px solid var(--accent);
		outline-offset: -2px;
	}

	.menu-name,
	.menu-desc {
		display: block;
	}

	.menu-name {
		font-size: 0.875rem;
		font-weight: 700;
	}

	.menu-desc {
		font-size: 0.8125rem;
		color: var(--text-muted);
	}
</style>
