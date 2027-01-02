<script lang="ts">
	import { tick } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import type { BlockEditorProps } from '../types';
	import type { TextConfig } from '.';
	import RichText from './RichText.svelte';
	import { continueList, insertLink, linkTarget, toggleList, toggleMark, type TextEdit } from './textEdits';

	let { config = $bindable() }: BlockEditorProps<TextConfig> = $props();

	const uid = $props.id();
	let area: HTMLTextAreaElement;
	let linkInput = $state<HTMLInputElement>();
	let link = $state<{ at: TextEdit; label: string; url: string; bad: boolean } | null>(null);

	const current = (): TextEdit => ({ text: config.text, start: area.selectionStart, end: area.selectionEnd });

	async function apply(edit: TextEdit) {
		config.text = edit.text;
		await tick();
		area.focus();
		area.setSelectionRange(edit.start, edit.end);
	}

	async function openLink() {
		const at = current();
		link = { at, label: at.text.slice(at.start, at.end), url: '', bad: false };
		await tick();
		linkInput?.focus();
	}

	function addLink() {
		if (!link) return;
		const target = linkTarget(link.url);
		if (!target) {
			link.bad = true;
			linkInput?.focus();
			return;
		}
		// Where the cursor was, in case the text changed meanwhile.
		const start = Math.min(link.at.start, config.text.length);
		const end = config.text === link.at.text ? link.at.end : start;
		void apply(insertLink({ text: config.text, start, end }, link.label, target));
		link = null;
	}

	function onLinkKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			// Not the block's own Save.
			e.preventDefault();
			addLink();
		} else if (e.key === 'Escape') {
			link = null;
			area.focus();
		}
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			const next = continueList(current());
			if (!next) return;
			e.preventDefault();
			void apply(next);
		} else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'b' || e.key === 'i')) {
			e.preventDefault();
			void apply(toggleMark(current(), e.key === 'b' ? '**' : '_', m.blocks_text_placeholder()));
		}
	}
</script>

<div class="field">
	<label for="{uid}-text">{m.blocks_text_field()}</label>
	<div class="btn-row" role="group" aria-label={m.blocks_text_formatting()}>
		<button
			type="button"
			class="btn"
			onclick={() => apply(toggleMark(current(), '**', m.blocks_text_placeholder()))}
			><strong>{m.blocks_text_bold()}</strong></button
		>
		<button
			type="button"
			class="btn"
			onclick={() => apply(toggleMark(current(), '_', m.blocks_text_placeholder()))}
			><em>{m.blocks_text_italic()}</em></button
		>
		<button type="button" class="btn" onclick={() => apply(toggleList(current()))}>{m.blocks_text_list()}</button>
		<button type="button" class="btn" aria-expanded={link !== null} onclick={openLink}>{m.blocks_text_link()}</button>
	</div>

	{#if link}
		<div class="link-form">
			<div class="field">
				<label for="{uid}-url">{m.blocks_text_link_address()}</label>
				<input
					id="{uid}-url"
					type="text"
					inputmode="url"
					autocapitalize="none"
					autocomplete="off"
					spellcheck="false"
					placeholder="https://"
					aria-invalid={link.bad}
					aria-describedby={link.bad ? `${uid}-url-error` : undefined}
					bind:value={link.url}
					bind:this={linkInput}
					onkeydown={onLinkKeydown}
				/>
			</div>
			<div class="field">
				<label for="{uid}-label">{m.blocks_text_link_words()}</label>
				<input id="{uid}-label" type="text" bind:value={link.label} onkeydown={onLinkKeydown} />
			</div>
			{#if link.bad}
				<p class="error" id="{uid}-url-error" role="alert">{m.blocks_text_link_bad()}</p>
			{/if}
			<div class="btn-row">
				<button type="button" class="btn btn-outline" onclick={() => (link = null)}>{m.action_cancel()}</button>
				<button type="button" class="btn btn-primary" onclick={addLink}>{m.blocks_text_link_add()}</button>
			</div>
		</div>
	{/if}

	<textarea
		id="{uid}-text"
		rows="8"
		required
		maxlength="10000"
		aria-describedby="{uid}-help"
		bind:value={config.text}
		bind:this={area}
		onkeydown={onKeydown}
	></textarea>
	<p class="card-note" id="{uid}-help">{m.blocks_text_help()}</p>
</div>

{#if config.text.trim()}
	<div class="preview">
		<p class="card-eyebrow">{m.blocks_text_preview()}</p>
		<RichText source={config.text} />
	</div>
{/if}

<style>
	.link-form,
	.preview {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		padding: 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--surface-2);
	}

	/* 16px: anything smaller makes iOS zoom in on focus. */
	.field textarea {
		font-size: 1rem;
		line-height: 1.45;
	}
</style>
