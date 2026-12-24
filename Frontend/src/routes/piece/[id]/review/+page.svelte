<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { beforeNavigate } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	// Type-only: the engine runtime stays in `EngineScoreView`'s own lazy chunk.
	import type { NoteId, OnsetIndex, Score } from 'notation-engine';
	import AppHeader from '$lib/components/AppHeader.svelte';
	import { MidiPlayer } from '$lib/audio/player';
	import ConfirmButton from '$lib/components/ConfirmButton.svelte';
	import ConfirmPartsPanel, { type PartChoice } from '$lib/components/ConfirmPartsPanel.svelte';
	import PdfView from '$lib/components/PdfView.svelte';
	import EngineScoreView from '$lib/components/EngineScoreView.svelte';
	import '$lib/styles/shell.css';
	import { resolvedTheme } from '$lib/theme';
	import { withSubmitting } from '$lib/utils/enhance';
	import { clampZoom, MIN_ZOOM, MAX_ZOOM, ZOOM_STEP } from '$lib/actions/pinchZoom';
	import { parseMusicXmlFile } from '$lib/musicxml/parser';
	import { applyPartNameAssignments, type PartNameAssignment } from '$lib/musicxml/partNameRewriter';
	import { EditableScore, type DurationType, type NotePitch } from '$lib/musicxml/editableScore';
	import { EditHistory } from '$lib/musicxml/editHistory';
	import { matchEditableNotes, stepEditableNote, type NoteMatch } from '$lib/components/score/editableNoteMatch';
	import { printedMeasureNumber } from '$lib/components/score/engineAdapter';
	import { capitalize } from '$lib/notation/voicePartAssignment';
	import { m } from '$lib/paraglide/messages';
	import { lh } from '$lib/i18n';
	import { groupTabHref } from '$lib/cleanUrls';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let approving = $state(false);
	let discarding = $state(false);
	let submittingEdit = $state(false);
	let generatingLyrics = $state(false);
	let confirmingParts = $state(false);

	// Client-side re-parse of the draft/live version's own MusicXML, purely
	// to surface `ambiguousParts` here -- the score itself still renders via
	// `EngineScoreView`'s own separate rendering path below, untouched by this.
	// Wrapped defensively: `data.xml` is always real content the Backend
	// already accepted, but a parse failure here should just hide the
	// confirm-parts panel rather than break the whole review page.

	let parsed = $derived.by(() => {
		try {
			return parseMusicXmlFile(data.xml);
		} catch {
			return null;
		}
	});

	// The reviewer's in-progress part assignments for this draft, keyed by
	// `AmbiguousPart.partId`. An entry absent from this record is exactly
	// what "not yet resolved" looks like -- see `ConfirmPartsPanel`'s own
	// `PartChoice` doc comment for why there's no explicit third option.
	let assignments = $state<Record<string, PartChoice>>({});

	let allResolved = $derived(
		!parsed?.ambiguousParts?.length || parsed.ambiguousParts.every((p) => assignments[p.partId] !== undefined)
	);

	// `assignVoiceParts` always fills every SATB base with a placeholder
	// `VoicePartInfo` even when no track resolved to it (so the mixer shows
	// all four voices on an SA-only piece too) -- `ConfirmPartsPanel`'s own
	// desk-number defaulting treats any `existingParts` entry as "desk 1
	// already taken" for that voice, so a phantom placeholder here made
	// every first pick in an ambiguous-heavy file (like a whole SATB
	// export with generic part names) default to desk 2 instead of the
	// plain, unsplit id. Only pass parts genuinely backed by a track.
	let realExistingParts = $derived(
		parsed ? parsed.parts.filter((p) => Object.values(parsed.trackParts).includes(p.id)) : []
	);

	/** A resolved choice's label, matching `VoicePartInfo.label`'s own
	 * `capitalize(base)[ subIndex]` / "Accompaniment" convention exactly, so
	 * a part corrected here reads identically to one the file already named
	 * itself once it's re-parsed. */
	function choiceLabel(choice: PartChoice): string {
		if (choice.kind === 'accompaniment') return 'Accompaniment';
		return choice.subIndex !== undefined ? `${capitalize(choice.base)} ${choice.subIndex}` : capitalize(choice.base);
	}

	// Built on top of any unsaved note edits: Confirm parts rewrites the
	// draft's file and reloads the page, which would otherwise drop them.
	let correctedXml = $derived.by(() => {
		if (!parsed?.ambiguousParts?.length) return '';
		const partAssignments: PartNameAssignment[] = parsed.ambiguousParts
			.filter((p) => assignments[p.partId] !== undefined)
			.map((p) => ({ partId: p.partId, label: choiceLabel(assignments[p.partId]) }));
		// `dirty` reads `workingXml`, so this re-derives after every edit.
		return applyPartNameAssignments(dirty && editable ? editable.exportMusicXml() : data.xml, partAssignments);
	});

	// `EngineScoreView`'s own built-in zoom pill is hidden here (see the
	// `pane-score` style block below) and this one substituted instead --
	// its default styling (bordered/tinted buttons, an `!important`-pinned
	// solid "100%") is its own look, tuned for the full-width top bar it's
	// normally part of, and fighting that with more `!important` overrides
	// was worse than just driving `EngineScoreView`'s already-bindable `zoom`
	// directly from a pill built the same way `PdfView`'s already is (same
	// `$lib/actions/pinchZoom` step/clamp both already share).
	let scoreZoom = $state(1);
	function scoreZoomBy(delta: number): void {
		scoreZoom = clampZoom(scoreZoom + delta);
	}

	// Whether the floating AI-edit chat panel is expanded. Independent of
	// the measure-range state below -- a click on the score while this is
	// closed still populates `measureStartInput`/`measureEndInput`, so
	// opening the panel afterward shows the range already filled in.
	let chatOpen = $state(false);

	// AI-edit measure-range picker state -- only relevant/shown while
	// `data.draftId` is null (no pending draft to review instead). Auto-filled
	// by two clicks on the score (see `handleMeasureClick`), still
	// hand-editable -- deliberately no visual highlight band in this first
	// version, just the two number fields. Kept as strings, not numbers, so
	// the inputs start out genuinely empty rather than "0".
	let measureStartInput = $state('');
	let measureEndInput = $state('');
	let message = $state('');

	/** First click after a fresh/completed selection sets the start and
	 * clears the end; the next click sets the end, swapping the two if it
	 * landed before the start (so dragging backward doesn't have to be done
	 * in a particular order to make sense). */
	function handleMeasureClick(measureNumber: number): void {
		const start = measureStartInput ? Number(measureStartInput) : null;
		const end = measureEndInput ? Number(measureEndInput) : null;
		if (start === null || end !== null) {
			measureStartInput = String(measureNumber);
			measureEndInput = '';
		} else if (measureNumber < start) {
			measureEndInput = String(start);
			measureStartInput = String(measureNumber);
		} else {
			measureEndInput = String(measureNumber);
		}
	}

	let canSubmitEdit = $derived(!!measureStartInput && !!measureEndInput && !!message.trim());

	// Playback: this page already re-parses the draft/live version's own
	// MusicXML into `parsed` above (for the ambiguous-parts panel), which is
	// exactly the `ParsedMIDI` shape `MidiPlayer` needs -- no mixer/tempo
	// control or cursor-follow here, this is the same bottom playback bar
	// the main piece page uses (play/pause + scrubber), just "let an admin
	// hear the piece while reviewing it", same synth.
	let player: MidiPlayer | undefined = $state();
	let isPlaying = $state(false);
	let positionMs = $state(0);
	let durationMs = $state(0);
	let rafHandle: number;

	function tick() {
		if (player) {
			positionMs = player.positionMs;
			isPlaying = player.isPlaying;
		}
		rafHandle = requestAnimationFrame(tick);
	}

	onMount(() => {
		let destroyed = false;
		MidiPlayer.create().then((created) => {
			if (destroyed) {
				created.destroy();
				return;
			}
			player = created;
		});
		rafHandle = requestAnimationFrame(tick);
		return () => {
			destroyed = true;
			cancelAnimationFrame(rafHandle);
			player?.destroy();
		};
	});

	// Loads (or reloads) whenever either becomes available/changes -- covers
	// the ordinary case (player finishes initializing after `parsed` is
	// already there) and a client-side nav to a different piece reusing this
	// same component instance.
	$effect(() => {
		if (!player || !playbackParsed) return;
		void player.load(playbackParsed).then(() => {
			durationMs = player?.duration ?? 0;
		});
	});

	async function togglePlay() {
		if (!player) return;
		if (player.isPlaying) player.pause();
		else await player.play();
	}

	function seek(ms: number) {
		player?.seek(ms);
	}

	function formatTime(ms: number): string {
		const totalSeconds = Math.floor(ms / 1000);
		const minutes = Math.floor(totalSeconds / 60);
		const seconds = totalSeconds % 60;
		return `${minutes}:${seconds.toString().padStart(2, '0')}`;
	}

	let seekPct = $derived(durationMs > 0 ? (positionMs / durationMs) * 100 : 0);

	// --- Note editor ---------------------------------------------------------
	//
	// "Edit notes" mode: tap a note on the engraved score, fix it with the
	// toolbar or the keyboard, save to the working draft, publish with the
	// existing Approve. The model is `EditableScore` (the MusicXML DOM itself,
	// mutated in place, so everything the tools never touch survives a save
	// byte for byte); the score view only ever redraws its `serialize()`d
	// text. Taps come back as engine note ids and are paired with the model's
	// notes by staff, bar, onset and pitch (`matchEditableNotes`), which keeps
	// a soprano/alto unison or the piano doubling a voice apart.

	// Edits coalesce into one redraw: notation-engine re-imports and relays
	// out the whole score per redraw, a few hundred ms on a long one.
	const RENDER_DEBOUNCE_MS = 150;
	const NO_NOTES: readonly NoteId[] = [];

	let editing = $state(false);
	// Built lazily on the first "Edit notes", from `data.xml`.
	let editable = $state.raw<EditableScore | null>(null);
	let editableSource: string | null = null;
	let editorUnavailable = $state(false);
	const history = new EditHistory();
	let canUndo = $state(false);
	let canRedo = $state(false);
	// `serialize()` of the model now, and as last loaded from the server.
	let workingXml = $state('');
	let savedXml = $state('');
	// What the score view draws: `data.xml` until the first edit, then the
	// model's text, `RENDER_DEBOUNCE_MS` behind it.
	let renderXml = $state(untrack(() => data.xml));
	let renderTimer: ReturnType<typeof setTimeout> | undefined;
	// Bumped per edit so what reads the (non-reactive) model re-derives.
	let modelVersion = $state(0);
	let selectedIndex = $state<number | null>(null);
	let notice = $state<string | null>(null);
	let savingEdits = $state(false);
	let saveError = $state<string | null>(null);
	// Set while one of this page's own forms is leaving (save, discard, a new
	// AI draft), so the unsaved-edits guard stays quiet for it.
	let leavingOnPurpose = false;
	// A save reloads the same notes, so the selection can stay put.
	let keepSelectionOnReload = false;
	let engineScore = $state.raw<Score | null>(null);
	let engineOnsets: OnsetIndex | null = null;
	let noteMatch = $state.raw<NoteMatch | null>(null);
	let scoreScroller = $state<HTMLDivElement | undefined>();
	let scoreView = $state<ReturnType<typeof EngineScoreView> | undefined>();
	let scoreRendering = $state(false);
	let pendingScrollTop: number | null = null;
	// The text the score view last finished drawing (for the e2e probe).
	let drawnXml = '';

	let dirty = $derived(editable !== null && workingXml !== savedXml);

	// The playback bar plays what is on screen, edits included.
	let playbackParsed = $derived.by(() => {
		const xml = renderXml;
		if (xml === data.xml) return parsed;
		try {
			return parseMusicXmlFile(xml);
		} catch {
			return null;
		}
	});

	// A new `data.xml` (a save, Confirm parts, Discard, a new AI draft) is a
	// fresh baseline: history starts over and the model is rebuilt from it.
	$effect(() => {
		const source = data.xml;
		untrack(() => {
			if (source === editableSource) return;
			const keepSelection = keepSelectionOnReload;
			keepSelectionOnReload = false;
			const shown = renderXml;
			editable = null;
			editableSource = null;
			history.reset();
			syncHistory();
			notice = null;
			if (!keepSelection) selectedIndex = null;
			if (editing) buildEditable();
			// `buildEditable` sets it; TS narrowed it to null above.
			const model = editable as EditableScore | null;
			// After a save the view already shows exactly these notes: no
			// redraw for the round trip.
			if (!model || model.serialize() !== shown) {
				clearTimeout(renderTimer);
				renderTimer = undefined;
				renderXml = source;
			}
			if (selectedIndex !== null && !model?.get(selectedIndex)) selectedIndex = null;
			rematch();
		});
	});

	function buildEditable(): boolean {
		if (editable && editableSource === data.xml) return true;
		try {
			editable = new EditableScore(data.xml);
		} catch {
			editable = null;
			editorUnavailable = true;
			return false;
		}
		editableSource = data.xml;
		workingXml = savedXml = editable.serialize();
		modelVersion++;
		return true;
	}

	function toggleEditing(): void {
		if (editing) {
			editing = false;
			selectedIndex = null;
			notice = null;
			return;
		}
		if (!buildEditable()) return;
		editing = true;
		rematch();
	}

	function syncHistory(): void {
		canUndo = history.canUndo;
		canRedo = history.canRedo;
	}

	/** Pairs the drawn notes with the model's, after every redraw (and when
	 * the model is first built over an already drawn score). */
	function rematch(): void {
		noteMatch =
			editable && engineScore && engineOnsets
				? matchEditableNotes(engineScore, (id) => engineOnsets?.onsetWholes(id), editable)
				: null;
	}

	function handleScore(score: Score, onsets: OnsetIndex): void {
		drawnXml = renderXml;
		engineScore = score;
		engineOnsets = onsets;
		rematch();
		// The engine relays the whole score out on a redraw; put the pane
		// back where the editor was looking.
		const top = pendingScrollTop;
		pendingScrollTop = null;
		if (top !== null && scoreScroller) {
			scoreScroller.scrollTop = top;
			requestAnimationFrame(() => {
				if (scoreScroller) scoreScroller.scrollTop = top;
			});
		}
	}

	function scheduleRender(): void {
		clearTimeout(renderTimer);
		renderTimer = setTimeout(() => {
			renderTimer = undefined;
			if (renderXml === workingXml) return;
			pendingScrollTop = scoreScroller?.scrollTop ?? null;
			renderXml = workingXml;
		}, RENDER_DEBOUNCE_MS);
	}

	// Edit mode paints the selection with the view's practice-step channel:
	// the note in the cursor colour with a ring round its head, scrolled
	// into view only when it is off screen, and a tap only reported back
	// (the view paints nothing of its own). An empty list while nothing is
	// selected keeps the playback cursor off too.
	let editHighlight = $derived.by((): readonly NoteId[] | null => {
		if (!editing) return null;
		const id = selectedIndex !== null ? noteMatch?.editableToEngine.get(selectedIndex) : undefined;
		return id ? [id] : NO_NOTES;
	});

	function handleNoteClick(_wholeNotes: number, _midiPitch: number | null, noteId: NoteId): void {
		if (!editing) return;
		// A redraw is pending: the drawn notes are a step behind the model.
		if (renderTimer !== undefined) return;
		const index = noteMatch?.engineToEditable.get(noteId);
		if (index === undefined) return;
		selectedIndex = index;
		notice = null;
	}

	// In edit mode a tap selects a note; it must not also move the AI-edit
	// range.
	function handleScoreMeasureClick(measureNumber: number): void {
		if (!editing) handleMeasureClick(measureNumber);
	}

	let selected = $derived.by(() => {
		modelVersion;
		const score = editable;
		const index = selectedIndex;
		if (!score || index === null) return null;
		const note = score.get(index);
		if (!note) return null;
		const engineId = noteMatch?.editableToEngine.get(index);
		const measure = engineId ? engineScore?.measureOfNote(engineId) : undefined;
		return {
			note,
			duration: score.noteDuration(index),
			partName: score.partName(note.partId) || note.partId,
			bar: measure ? printedMeasureNumber(measure) : note.measureIndex + 1
		};
	});

	const ACCIDENTAL_SIGN: Record<number, string> = { [-2]: '𝄫', [-1]: '♭', 0: '', 1: '♯', 2: '𝄪' };
	function pitchLabel(pitch: NotePitch | null): string {
		if (!pitch) return m.review_editor_rest_label();
		return `${pitch.step}${ACCIDENTAL_SIGN[pitch.alter] ?? ''}${pitch.octave}`;
	}

	/** Applies one edit to the selected note. A refusal (the model returns
	 * `false`, or nothing changed) leaves history alone and shows `refused`. */
	function edit(apply: (score: EditableScore, index: number) => boolean | void, refused?: string): void {
		if (!editable || selectedIndex === null) return;
		const before = workingXml;
		const result = apply(editable, selectedIndex);
		const after = editable.serialize();
		if (result === false || after === before) {
			notice = refused ?? m.review_editor_edit_refused();
			return;
		}
		history.record(before);
		commit(after);
	}

	function commit(xml: string): void {
		workingXml = xml;
		syncHistory();
		modelVersion++;
		notice = null;
		saveError = null;
		scheduleRender();
	}

	function transpose(semitones: number): void {
		if (selected?.note.isRest) return;
		edit((score, index) => score.transpose(index, semitones));
	}

	function toRest(): void {
		if (selected?.note.isRest) return;
		edit((score, index) => score.deleteToRest(index));
	}

	function setAccidental(alter: number): void {
		edit((score, index) => score.setAccidental(index, alter));
	}

	function setDuration(type: DurationType): void {
		const dots = selected?.duration?.dots ?? 0;
		edit((score, index) => score.setDuration(index, { type, dots }), m.review_editor_duration_refused());
	}

	function toggleDot(): void {
		const current = selected?.duration;
		if (!current?.type) return;
		const type = current.type;
		edit(
			(score, index) => score.setDuration(index, { type, dots: current.dots ? 0 : 1 }),
			m.review_editor_duration_refused()
		);
	}

	/** Undo and redo swap the whole model for a snapshot. Indices only shift
	 * after a note whose length changed, so the selection usually holds. */
	function restore(snapshot: string | undefined): void {
		if (snapshot === undefined) return;
		editable = new EditableScore(snapshot);
		if (selectedIndex !== null && !editable.get(selectedIndex)) selectedIndex = null;
		commit(editable.serialize());
	}

	function undo(): void {
		restore(history.undo(workingXml));
	}

	function redo(): void {
		restore(history.redo(workingXml));
	}

	function stepSelection(direction: 1 | -1): void {
		if (!editable || selectedIndex === null) return;
		const next = stepEditableNote(editable.list(), selectedIndex, direction);
		if (next !== null) {
			selectedIndex = next;
			notice = null;
		}
	}

	const DURATIONS: { type: DurationType; label: () => string }[] = [
		{ type: 'whole', label: m.review_editor_whole },
		{ type: 'half', label: m.review_editor_half },
		{ type: 'quarter', label: m.review_editor_quarter },
		{ type: 'eighth', label: m.review_editor_eighth },
		{ type: '16th', label: m.review_editor_16th }
	];
	const ACCIDENTALS: { alter: number; sign: string; label: () => string }[] = [
		{ alter: -1, sign: '♭', label: m.review_editor_flat },
		{ alter: 0, sign: '♮', label: m.review_editor_natural },
		{ alter: 1, sign: '♯', label: m.review_editor_sharp }
	];

	/** Desktop shortcuts, only in edit mode and never while typing in a
	 * field (the AI-edit form, the part pickers). */
	function handleKeydown(event: KeyboardEvent): void {
		if (!editing || !editable || event.defaultPrevented) return;
		if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
		const mod = event.metaKey || event.ctrlKey;
		const key = event.key.toLowerCase();
		if (mod && key === 'z') {
			event.preventDefault();
			if (event.shiftKey) redo();
			else undo();
			return;
		}
		if (mod && key === 'y') {
			event.preventDefault();
			redo();
			return;
		}
		if (mod || event.altKey || selectedIndex === null) return;
		switch (event.key) {
			case 'ArrowUp':
				transpose(event.shiftKey ? 12 : 1);
				break;
			case 'ArrowDown':
				transpose(event.shiftKey ? -12 : -1);
				break;
			case 'ArrowLeft':
				stepSelection(-1);
				break;
			case 'ArrowRight':
				stepSelection(1);
				break;
			case 'Backspace':
			case 'Delete':
				toRest();
				break;
			case 'Escape':
				selectedIndex = null;
				notice = null;
				break;
			default:
				return;
		}
		event.preventDefault();
	}

	// --- Saving and leaving ---

	/** "Save draft": the model's full MusicXML goes in at submit time rather
	 * than through a bound hidden input, so a long score's text is not
	 * copied into the DOM on every edit. */
	const submitSave: SubmitFunction = ({ formData, cancel }) => {
		if (!editable) {
			cancel();
			return;
		}
		formData.set('editedXml', editable.exportMusicXml());
		savingEdits = true;
		saveError = null;
		leavingOnPurpose = true;
		keepSelectionOnReload = true;
		return async ({ result, update }) => {
			savingEdits = false;
			if (result.type === 'failure') {
				keepSelectionOnReload = false;
				const failure = result.data as { error?: string } | undefined;
				saveError = failure?.error ?? m.errors_could_not_reach_server();
			}
			await update({ reset: false });
			leavingOnPurpose = false;
		};
	};

	/** A form that reloads this page with new content (Discard, Confirm
	 * parts, a new AI draft). `askFirst` confirms dropping unsaved edits
	 * first, for the ones that would silently replace them. */
	function submitLeaving(set: (value: boolean) => void, askFirst = false): SubmitFunction {
		return ({ cancel }) => {
			if (askFirst && dirty && !confirm(m.review_editor_replace_confirm())) {
				cancel();
				return;
			}
			set(true);
			leavingOnPurpose = true;
			return async ({ update }) => {
				set(false);
				await update();
				leavingOnPurpose = false;
			};
		};
	}

	beforeNavigate((navigation) => {
		if (!dirty || leavingOnPurpose) return;
		// Closing the tab or leaving the app: `handleBeforeUnload` asks.
		if (navigation.willUnload) return;
		if (!confirm(m.review_editor_leave_confirm())) navigation.cancel();
	});

	function handleBeforeUnload(event: BeforeUnloadEvent): void {
		if (!dirty || leavingOnPurpose) return;
		event.preventDefault();
		event.returnValue = '';
	}

	// The e2e probe (`e2e/review-editor.spec.ts`): where a note is on screen
	// and what is selected. Dev server or `?e2e` only.
	onMount(() => {
		if (!import.meta.env.DEV && !new URLSearchParams(location.search).has('e2e')) return;
		const probe = {
			notes: () => editable?.list() ?? [],
			noteRect: (index: number) => {
				const id = noteMatch?.editableToEngine.get(index);
				return id ? (scoreView?.noteClientRect(id) ?? null) : null;
			},
			selected: () => (selectedIndex !== null ? (editable?.get(selectedIndex) ?? null) : null),
			settled: () => !scoreRendering && renderTimer === undefined && drawnXml === renderXml
		};
		(window as unknown as { __divisiReviewProbe?: typeof probe }).__divisiReviewProbe = probe;
		return () => {
			delete (window as unknown as { __divisiReviewProbe?: typeof probe }).__divisiReviewProbe;
		};
	});
</script>

<svelte:window onkeydown={handleKeydown} onbeforeunload={handleBeforeUnload} />

<AppHeader title={data.pieceTitle} />

<!-- Deliberately not `<main class="shell">` (every other page's normal-flow,
     scrolls-with-the-document container) -- this page must fill exactly the
     viewport below the fixed header with no page-level scroll at all, only
     the PDF/score panes scroll internally. `.review-shell` is
     `position: fixed`, sized to that gap directly (reusing `.shell`'s own
     `6.5rem` header clearance and matching its own bottom clearance so it
     lines up with every other page), rather than a normal-flow box the
     document could still grow past. -->
<main class="review-shell">
	<!-- Only rendered while a draft is actually pending -- sized to its own
	     content (`flex: 0 0 auto`), not a fixed-height docked panel, and
	     simply absent otherwise so the compare panes below get the room. -->
	{#if data.draftId}
		<div class="draft-bar">
			{#if form?.error}<p class="error">{form.error}</p>{/if}
			<p class="hint">{m.review_hint_with_draft()}</p>
			{#if parsed?.ambiguousParts?.length}
				<ConfirmPartsPanel
					ambiguousParts={parsed.ambiguousParts}
					existingParts={realExistingParts}
					{assignments}
					onchange={(partId, choice) => {
						if (choice === undefined) {
							const next = { ...assignments };
							delete next[partId];
							assignments = next;
						} else {
							assignments = { ...assignments, [partId]: choice };
						}
					}}
				/>
				<form method="POST" action="?/resolveParts" use:enhance={submitLeaving((v) => (confirmingParts = v))}>
					<input type="hidden" name="draftId" value={data.draftId} />
					<input type="hidden" name="correctedXml" value={correctedXml} />
					<div class="btn-row">
						<button type="submit" class="btn btn-outline" disabled={confirmingParts || !allResolved}>
							{confirmingParts ? m.confirm_parts_confirming() : m.confirm_parts_confirm_button()}
						</button>
					</div>
				</form>
				<hr class="edit-panel-divider" />
			{/if}
			<div class="btn-row">
				<a class="text-link" href={lh(groupTabHref({ id: data.groupId, nickname: data.groupNickname }, 'tracks', '?view=admin'))}>
					{m.action_cancel()}
				</a>
				<ConfirmButton>
					{#snippet trigger(start)}
						<button type="button" class="btn btn-danger" onclick={start} disabled={approving || discarding}>
							{m.review_draft_discard()}
						</button>
					{/snippet}
					{#snippet confirm(cancel)}
						<p class="confirm-note">{m.review_draft_discard_confirm()}</p>
						<form method="POST" action="?/discard" use:enhance={submitLeaving((v) => (discarding = v))}>
							<input type="hidden" name="draftId" value={data.draftId} />
							<button type="submit" class="text-link text-link--danger" disabled={discarding}>
								{m.review_draft_discard()}
							</button>
							<button type="button" class="text-link" onclick={cancel} disabled={discarding}>
								{m.action_cancel()}
							</button>
						</form>
					{/snippet}
				</ConfirmButton>
				<form method="POST" action="?/approve" use:enhance={withSubmitting((v) => (approving = v))}>
					<input type="hidden" name="draftId" value={data.draftId} />
					<input type="hidden" name="groupId" value={data.groupId} />
					<input type="hidden" name="groupNickname" value={data.groupNickname ?? ''} />
					<button type="submit" class="btn btn-primary" disabled={approving || discarding || !allResolved || dirty}>
						{approving ? m.groups_uploading() : m.review_draft_approve()}
					</button>
				</form>
			</div>
			{#if !allResolved}
				<p class="hint">{m.confirm_parts_all_resolved_hint()}</p>
			{/if}
			{#if dirty}
				<p class="hint">{m.review_editor_save_before_approve()}</p>
			{/if}
		</div>
	{/if}

	<div class="compare-panes" class:single-pane={!data.hasPdf}>
		<!-- A Tracks-tab upload with ambiguous parts can reach this page
		     with a music file but no PDF yet (Part A's own producers --
		     "Generate lyrics from PDF", AI edit -- never run PDF-less, so
		     this only ever applies to that new path). Skipping the pane
		     outright rather than handing `PdfView` an empty/failing URL
		     -- `single-pane` above hands the score the full width instead
		     of a broken half-empty layout. -->
		{#if data.hasPdf}
			<div class="pane">
				<PdfView pdfUrl={data.pdfUrl} pieceId={data.pieceId} canMarkup={false} />
			</div>
		{/if}
		<!-- `pane-score`: unlike `PdfView` (which scrolls its own content
		     internally and keeps its zoom pill fixed outside that scroll),
		     `EngineScoreView` relies on an ancestor to scroll (see its own
		     `scrollAncestor` doc comment) and renders its zoom controls
		     as part of that same scrolling content, sticky-top by default.
		     `.pane-score-scroll` is that scrolling ancestor; `.pane-score`
		     itself stays non-scrolling so the zoom pill (repositioned
		     bottom-right in the style block below, to match `PdfView`'s)
		     can anchor to it and float free of the score's own scroll,
		     the same "non-positioned scroll wrapper, positioned parent"
		     escape `PdfView` gets for free from its own internal structure. -->
		<div class="pane pane-score">
			<!-- The note editor's controls: a strip above the score's own
			     scroll, so they stay put while the score scrolls. Off by
			     default, so the page still reads as review first. -->
			<div class="edit-bar">
				<button
					type="button"
					class="tab"
					class:active={editing}
					aria-pressed={editing}
					onclick={toggleEditing}
					disabled={editorUnavailable}
					title={m.review_editor_toggle_title()}
				>
					{m.review_editor_toggle()}
				</button>
				{#if editing}
					<button type="button" class="tool-btn" onclick={undo} disabled={!canUndo} aria-label={m.review_editor_undo()} title={m.review_editor_undo()}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5" /><path d="M4 9h11a5 5 0 0 1 0 10h-3" /></svg>
					</button>
					<button type="button" class="tool-btn" onclick={redo} disabled={!canRedo} aria-label={m.review_editor_redo()} title={m.review_editor_redo()}>
						<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 14 5-5-5-5" /><path d="M20 9H9a5 5 0 0 0 0 10h3" /></svg>
					</button>
				{/if}
				{#if editing || dirty}
					<form method="POST" action="?/saveEdits" class="save-form" use:enhance={submitSave}>
						<input type="hidden" name="draftId" value={data.draftId ?? ''} />
						<input type="hidden" name="fileName" value={data.saveFileName} />
						{#if dirty}<span class="edit-status" role="status">{m.review_editor_unsaved()}</span>{/if}
						<button type="submit" class="btn btn-primary btn-compact" disabled={!dirty || savingEdits}>
							{savingEdits ? m.review_editor_saving() : m.review_editor_save()}
						</button>
					</form>
				{/if}
			</div>
			{#if editorUnavailable}
				<p class="edit-notice">{m.review_editor_unavailable()}</p>
			{/if}
			{#if saveError}
				<p class="edit-notice edit-notice--error" role="alert">{saveError}</p>
			{/if}
			{#if editing}
				<div class="note-tools" role="toolbar" aria-label={m.review_editor_tools()}>
					{#if selected}
						{@const note = selected.note}
						{@const duration = selected.duration}
						<div class="note-label">
							<strong>{pitchLabel(note.isRest ? null : note.pitch)}</strong>
							<span>{m.review_editor_selected({ part: selected.partName, bar: selected.bar })}</span>
						</div>
						<div class="tool-group">
							<button
								type="button"
								class="tool-btn"
								onclick={(e) => transpose(e.shiftKey ? -12 : -1)}
								disabled={note.isRest}
								aria-label={m.review_editor_pitch_down()}
								title={m.review_editor_pitch_down()}
							>
								<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
							</button>
							<button
								type="button"
								class="tool-btn"
								onclick={(e) => transpose(e.shiftKey ? 12 : 1)}
								disabled={note.isRest}
								aria-label={m.review_editor_pitch_up()}
								title={m.review_editor_pitch_up()}
							>
								<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
							</button>
						</div>
						<div class="segmented" role="group" aria-label={m.review_editor_accidentals()}>
							{#each ACCIDENTALS as accidental (accidental.alter)}
								<button
									type="button"
									class="glyph"
									class:active={!note.isRest && note.pitch?.alter === accidental.alter}
									onclick={() => setAccidental(accidental.alter)}
									disabled={note.isRest}
									aria-label={accidental.label()}
									aria-pressed={!note.isRest && note.pitch?.alter === accidental.alter}
									title={accidental.label()}>{accidental.sign}</button
								>
							{/each}
						</div>
						<div class="segmented" role="group" aria-label={m.review_editor_durations()}>
							{#each DURATIONS as value (value.type)}
								<button
									type="button"
									class:active={duration?.type === value.type}
									onclick={() => setDuration(value.type)}
									aria-label={value.label()}
									aria-pressed={duration?.type === value.type}
									title={value.label()}
								>
									<svg viewBox="0 0 24 24" aria-hidden="true" class="note-glyph">
										{#if value.type === 'whole'}
											<ellipse cx="12" cy="13" rx="5.2" ry="3.6" class="hollow" />
										{:else}
											<ellipse cx="9.5" cy="17" rx="4.4" ry="3.2" transform="rotate(-20 9.5 17)" class:hollow={value.type === 'half'} />
											<path d="M13.6 16V3" class="stem" />
											{#if value.type === 'eighth' || value.type === '16th'}
												<path d="M13.6 3c0 3.5 4.4 4 4.4 8.5" class="stem" />
											{/if}
											{#if value.type === '16th'}
												<path d="M13.6 7c0 3.5 4.4 4 4.4 8.5" class="stem" />
											{/if}
										{/if}
									</svg>
								</button>
							{/each}
							<button
								type="button"
								class:active={(duration?.dots ?? 0) > 0}
								onclick={toggleDot}
								disabled={!duration?.type}
								aria-label={m.review_editor_dot()}
								aria-pressed={(duration?.dots ?? 0) > 0}
								title={m.review_editor_dot()}
							>
								<svg viewBox="0 0 24 24" aria-hidden="true" class="note-glyph"><circle cx="12" cy="12" r="2.6" /></svg>
							</button>
						</div>
						<button
							type="button"
							class="btn btn-compact"
							onclick={toRest}
							disabled={note.isRest}
							aria-label={m.review_editor_to_rest()}
							title={m.review_editor_to_rest()}
						>
							{m.review_editor_rest_label()}
						</button>
						<button
							type="button"
							class="tool-btn"
							onclick={() => (selectedIndex = null)}
							aria-label={m.review_editor_clear_selection()}
							title={m.review_editor_clear_selection()}
						>
							<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
						</button>
					{:else}
						<p class="hint">{m.review_editor_tap_hint()}</p>
					{/if}
				</div>
				{#if notice}
					<p class="edit-notice" role="status">{notice}</p>
				{/if}
			{/if}
			<div class="pane-score-scroll" bind:this={scoreScroller}>
				<EngineScoreView
					bind:this={scoreView}
					xml={renderXml}
					positionWholeNotes={0}
					scoreTheme={$resolvedTheme}
					showBadge={false}
					onMeasureClick={handleScoreMeasureClick}
					onNoteClick={handleNoteClick}
					onScore={handleScore}
					practiceNoteIds={editHighlight}
					practiceMarker="ring"
					bind:rendering={scoreRendering}
					bind:zoom={scoreZoom}
				/>
			</div>
			<!-- Sibling of `.pane-score-scroll`, not inside it -- see this
			     component's own script-block comment on why this exists
			     instead of `EngineScoreView`'s built-in one, and why it has to
			     live outside the scrolling wrapper to float free of it,
			     same reasoning as `.pane-score`'s own doc comment above. -->
			<div class="zoom-pill">
				<button onclick={() => scoreZoomBy(-ZOOM_STEP)} disabled={scoreZoom <= MIN_ZOOM} aria-label={m.zoom_out()}>
					−
				</button>
				<button onclick={() => (scoreZoom = 1)} class="zoom-level">{Math.round(scoreZoom * 100)}%</button>
				<button onclick={() => scoreZoomBy(ZOOM_STEP)} disabled={scoreZoom >= MAX_ZOOM} aria-label={m.zoom_in()}>
					+
				</button>
			</div>
		</div>
	</div>

	<!-- Floating AI-edit entry point -- replaces the old docked edit panel.
	     `position: absolute` within `.review-shell` (itself `position: fixed`),
	     so this anchors to the viewport-sized shell rather than scrolling
	     with either pane. Always rendered, draft or not -- see the panel's
	     own doc comment below for why the AI-edit form stays available
	     regardless of draft state. -->
	<button
		type="button"
		class="chat-fab"
		onclick={() => (chatOpen = !chatOpen)}
		aria-label={m.review_chat_toggle()}
		title={m.review_chat_toggle()}
	>
		<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
			<path d="M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-4 4v-4H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
		</svg>
	</button>

	{#if chatOpen}
		<div class="chat-panel">
			<div class="chat-panel-head">
				<p class="hint">{m.ai_edit_hint()}</p>
				<button type="button" class="icon-btn" onclick={() => (chatOpen = false)} aria-label={m.review_chat_close()}>
					<svg viewBox="0 0 24 24" aria-hidden="true">
						<path d="M18 6 6 18M6 6l12 12" />
					</svg>
				</button>
			</div>

			<!-- Same trigger as the Tracks tab's own "Generate lyrics from
			     PDF" button -- hidden once a draft is already pending, same
			     as there, since this always creates a fresh draft rather
			     than touching a pending one (see `+page.server.ts`'s own
			     `generateLyrics` action). -->
			{#if !data.draftId}
				<form method="POST" action="?/generateLyrics" use:enhance={submitLeaving((v) => (generatingLyrics = v), true)}>
					<button type="submit" class="btn btn-outline" disabled={generatingLyrics}>
						{generatingLyrics ? m.groups_uploading() : m.groups_generate_lyrics_button()}
					</button>
				</form>
			{/if}

			<!-- Always available, draft or not -- it complements whatever's on
			     screen (the pending draft above, if any, else the live
			     version) rather than being blocked until a draft is
			     resolved: an admin reviewing a draft with a wrong lyric
			     should be able to fix just that without discarding it first
			     (see `Backend/app/api/routes/library/edit.py`'s own doc
			     comment). Submitting refines/replaces whatever draft exists,
			     or creates a fresh one from the live version. -->
			<form
				method="POST"
				action="?/submitEdit"
				class="chat-composer"
				use:enhance={submitLeaving((v) => (submittingEdit = v), true)}
			>
				<div class="measure-fields">
					<label class="field">
						<span>{m.ai_edit_start_label()}</span>
						<input type="number" name="measure_start" min="1" bind:value={measureStartInput} required />
					</label>
					<label class="field">
						<span>{m.ai_edit_end_label()}</span>
						<input type="number" name="measure_end" min="1" bind:value={measureEndInput} required />
					</label>
				</div>
				<div class="composer-row">
					<textarea
						name="message"
						bind:value={message}
						aria-label={m.ai_edit_message_label()}
						placeholder={m.ai_edit_message_placeholder()}
						rows="2"
						required
					></textarea>
					<button
						type="submit"
						class="send-btn"
						disabled={submittingEdit || !canSubmitEdit}
						aria-label={submittingEdit ? m.ai_edit_submitting() : m.ai_edit_submit()}
						title={submittingEdit ? m.ai_edit_submitting() : m.ai_edit_submit()}
					>
						<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
							<path d="M3 11.5 20.5 3l-5 17.5-4-7-7-1.5z" />
						</svg>
					</button>
				</div>
			</form>
			{#if form?.error}<p class="error">{form.error}</p>{/if}
		</div>
	{/if}

	<footer class="review-playbar">
		<button
			type="button"
			class="play-btn"
			onclick={togglePlay}
			disabled={!player || !parsed}
			aria-label={isPlaying ? m.piece_pause() : m.piece_play()}
		>
			{#if isPlaying}
				<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
					<path d="M6 5h4v14H6zM14 5h4v14h-4z" />
				</svg>
			{:else}
				<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
					<path d="M8 5v14l11-7z" />
				</svg>
			{/if}
		</button>
		<div class="scrubber">
			<input
				type="range"
				class="seek-slider"
				style:--fill="{seekPct}%"
				min="0"
				max={durationMs}
				value={positionMs}
				aria-label={m.piece_seek()}
				oninput={(e) => seek(Number((e.target as HTMLInputElement).value))}
			/>
			<div class="time-row">
				<span>{formatTime(positionMs)}</span>
				<span>{formatTime(durationMs)}</span>
			</div>
		</div>
	</footer>
</main>

<style>
	/* Fills exactly the gap below the fixed `AppHeader` -- the same
	   clearance `.shell`'s own padding reserves elsewhere (`6.5rem` top /
	   `1.75rem` bottom + safe-area), just applied as a fixed box's
	   `top`/`bottom` instead of a normal-flow box's padding, since a
	   normal-flow box can still grow taller than the viewport and hand
	   scrolling to the whole page -- exactly what this page must not do.
	   `overflow: hidden` here is the actual "no scroll outside the editor"
	   rule; only `.pane` below (and the edit panel, if its content ever
	   needs to wrap more than it has room for) scroll internally. */
	.review-shell {
		position: fixed;
		top: calc(6.5rem + env(safe-area-inset-top));
		bottom: calc(1.75rem + env(safe-area-inset-bottom));
		left: 0;
		right: 0;
		overflow: hidden;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0 1.1rem 0.75rem;
	}

	/* Same play/pause + scrubber bar as the main piece page's bottom-bar
	   (`piece/[id]/+page.svelte`) -- reusing its exact look rather than the
	   small icon-only control this replaced, so playback reads the same
	   way everywhere in the app. Its own bordered card, not edge-to-edge,
	   since this page's other regions (`.draft-bar`/`.compare-panes`) are
	   already cards floating inside `.review-shell`'s padding. */
	.review-playbar {
		flex: 0 0 auto;
		display: flex;
		align-items: center;
		gap: 0.75rem;
		padding: 0.6rem 0.9rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
	}

	.play-btn {
		flex-shrink: 0;
		width: 44px;
		height: 44px;
		border-radius: 50%;
		border: none;
		background: var(--accent);
		color: var(--accent-contrast);
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		transition: background-color 0.15s ease;
	}

	.play-btn:hover {
		background: var(--accent-hover);
	}

	.play-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.play-btn svg {
		width: 20px;
		height: 20px;
	}

	.scrubber {
		flex: 1;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		min-width: 0;
	}

	.seek-slider {
		background: linear-gradient(
			to right,
			var(--accent) 0%,
			var(--accent) var(--fill),
			var(--surface-2) var(--fill),
			var(--surface-2) 100%
		);
	}

	.time-row {
		display: flex;
		justify-content: space-between;
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--text-muted);
	}

	/* The slim draft-decision bar -- only rendered while `data.draftId` is
	   set (see the template), so this never needs to account for a "no
	   draft" state itself. Sized to its own content (`flex: 0 0 auto`),
	   same card look as `.pane`/`.review-playbar`, not a fixed-height
	   docked panel. */
	.draft-bar {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		flex: 0 0 auto;
		padding: 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
		overflow-y: auto;
	}

	.hint {
		margin: 0;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	.confirm-note {
		margin: 0 0 0.35rem;
		max-width: 20rem;
		font-size: 0.8125rem;
		color: var(--text-muted);
	}

	.edit-panel-divider {
		width: 100%;
		margin: 0;
		border: none;
		border-top: 1px solid var(--border);
	}

	.btn-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.6rem;
	}

	.error {
		width: 100%;
		margin: 0;
		font-size: 0.8125rem;
		color: var(--danger);
	}

	.text-link {
		border: none;
		background: none;
		color: var(--accent);
		font-size: 0.8125rem;
		cursor: pointer;
	}

	.text-link--danger {
		color: var(--danger);
	}

	.field {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		font-size: 0.8125rem;
		min-width: 0;
	}

	.field input[type='number'] {
		width: 100%;
	}

	/* The floating AI-edit entry point. `position: absolute` within
	   `.review-shell` (itself `position: fixed`), bottom-right, sitting
	   just above `.review-playbar` -- that bar is ~4.1rem tall (its 44px
	   `.play-btn` plus 0.6rem top/bottom padding plus its 1px border), so
	   `bottom` clears it with a bit of room to spare. */
	.chat-fab {
		position: absolute;
		right: 1.25rem;
		bottom: calc(4.1rem + 1rem);
		width: 3.25rem;
		height: 3.25rem;
		border-radius: 50%;
		border: none;
		background: var(--accent);
		color: var(--accent-contrast);
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		box-shadow: var(--shadow);
		z-index: 3;
		transition: background-color 0.15s ease;
	}

	.chat-fab:hover {
		background: var(--accent-hover);
	}

	.chat-fab svg {
		width: 22px;
		height: 22px;
	}

	/* Anchored just above the FAB (its own 3.25rem height plus a small
	   gap), same card treatment as `.draft-bar`/`.pane`. Fixed-ish width,
	   capped height with internal scroll so a long error/hint never pushes
	   it off the top of `.review-shell`. */
	.chat-panel {
		position: absolute;
		right: 1.25rem;
		bottom: calc(4.1rem + 1rem + 3.25rem + 0.75rem);
		width: 21rem;
		max-width: calc(100vw - 2.5rem);
		max-height: min(32rem, calc(100% - 2rem));
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
		padding: 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface);
		box-shadow: var(--shadow);
		z-index: 3;
	}

	.chat-panel-head {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 0.5rem;
	}

	.chat-panel-head .hint {
		flex: 1;
	}

	/* Same icon-button look `SettingsDrawer.svelte`'s own close button
	   uses -- a plain stroke glyph on a transparent, circular hover
	   target, not this page's filled-icon convention (`.play-btn`/
	   `.chat-fab`/`.send-btn`), since this is a close affordance tucked
	   into a corner rather than a primary action. */
	.icon-btn {
		flex-shrink: 0;
		width: 1.75rem;
		height: 1.75rem;
		display: flex;
		align-items: center;
		justify-content: center;
		border: none;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--text);
		cursor: pointer;
	}

	.icon-btn:hover {
		background: var(--surface-2);
	}

	.icon-btn svg {
		width: 16px;
		height: 16px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	.chat-composer {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	/* The two measure-range fields side by side, compact -- this panel is
	   ~21rem wide, with no room for the old wide page's 4-across grid. */
	.measure-fields {
		display: flex;
		gap: 0.5rem;
	}

	.measure-fields .field {
		flex: 1;
	}

	/* The chat-style composer row: a rounded textarea with the submit
	   button as a small circular send icon at its trailing edge, instead
	   of a separate full-width pill button below it. */
	.composer-row {
		position: relative;
		display: flex;
	}

	.composer-row textarea {
		flex: 1;
		width: 100%;
		resize: vertical;
		padding: 0.55rem 2.5rem 0.55rem 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--surface-2, transparent);
		color: var(--text);
		font: inherit;
	}

	.send-btn {
		position: absolute;
		right: 0.35rem;
		bottom: 0.35rem;
		width: 1.9rem;
		height: 1.9rem;
		flex-shrink: 0;
		border: none;
		border-radius: 50%;
		background: var(--accent);
		color: var(--accent-contrast);
		display: flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
	}

	.send-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.send-btn svg {
		width: 15px;
		height: 15px;
	}

	.compare-panes {
		display: grid;
		grid-template-columns: 1fr;
		gap: 0.75rem;
		flex: 1;
		min-height: 0;
		min-width: 0;
	}

	/* 700px, not the 900px this started at -- lowered after finding the
	   panes only ever went side-by-side on a nearly-maximized wide window
	   in practice, which read as "eats half the screen" on anything more
	   modest. */
	@media (min-width: 700px) {
		.compare-panes {
			grid-template-columns: 1fr 1fr;
		}
	}

	/* No PDF pane at all (a music-only draft, see the template above) -- the
	   score pane gets the full width instead of the two-column split, at
	   every viewport. Comes after the `@media` block above on purpose so it
	   wins the cascade there too (same specificity, later wins). */
	.compare-panes.single-pane {
		grid-template-columns: 1fr;
	}

	.pane {
		position: relative;
		height: 100%;
		min-height: 0;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		/* `EngineScoreView`'s own `.score-container` never scrolls itself
		   when an ancestor can -- vertical scroll is meant to happen on
		   whichever ancestor actually has `overflow-y: auto` (see
		   `EngineScoreView.svelte`'s `scrollAncestor` doc comment; the player
		   page uses `.score-area` for that role). This pane (the PDF one --
		   `.pane-score` below overrides this back to `hidden`, see its own
		   comment) is that ancestor here, so it must scroll, not clip. */
		overflow: auto;
		background: var(--surface);
	}

	/* This pane itself no longer scrolls -- `.pane-score-scroll` inside it
	   does instead, so the zoom pill (repositioned below) has a
	   non-scrolling ancestor to anchor to and float free of the score's own
	   scroll, matching `PdfView`'s zoom pill (which gets this for free from
	   its own internal non-scrolling-outer/scrolling-inner structure). */
	.pane-score {
		overflow: hidden;
		/* The edit bar and note tools on top, the scrolling score under them. */
		display: flex;
		flex-direction: column;
	}

	/* --- Note editor --- */

	.edit-bar {
		flex: 0 0 auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem;
		padding: 0.5rem 0.6rem;
		border-bottom: 1px solid var(--border);
	}

	/* `flex-direction` spelled out: shell.css's global `form` rule is a
	   column. */
	.save-form {
		margin-left: auto;
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 0.5rem;
	}

	.edit-status {
		font-size: 0.75rem;
		font-weight: 600;
		color: var(--accent);
		white-space: nowrap;
	}

	.btn-compact {
		min-height: 2rem;
		padding: 0 0.75rem;
	}

	.note-tools {
		flex: 0 0 auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.4rem 0.5rem;
		padding: 0.45rem 0.6rem;
		border-bottom: 1px solid var(--border);
		background: var(--surface-2);
	}

	.note-tools .hint {
		padding: 0.35rem 0;
	}

	.note-label {
		display: flex;
		align-items: baseline;
		gap: 0.4rem;
		min-width: 0;
		margin-right: 0.15rem;
		font-size: 0.8125rem;
	}

	.note-label strong {
		font-size: 0.9375rem;
		font-variant-numeric: tabular-nums;
	}

	.note-label span {
		color: var(--text-muted);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.tool-group {
		display: flex;
		gap: 2px;
	}

	/* Same plain icon button as `PdfMarkupPanel.svelte`'s `.tool-btn`. */
	.tool-btn {
		min-width: 2.25rem;
		min-height: 2.25rem;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 1px solid transparent;
		border-radius: var(--radius-md);
		background: transparent;
		color: var(--text);
		cursor: pointer;
	}

	.tool-btn:hover:not(:disabled) {
		background: var(--surface);
		border-color: var(--border);
	}

	.tool-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.tool-btn svg {
		width: 18px;
		height: 18px;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}

	/* Same segmented picker as `PdfMarkupPanel.svelte`'s draw target, with
	   square, tap-sized cells. */
	.segmented {
		display: flex;
		gap: 2px;
		padding: 2px;
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
	}

	.segmented button {
		min-width: 2.125rem;
		min-height: 2.125rem;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border: 1px solid transparent;
		border-radius: 0.35rem;
		background: transparent;
		color: var(--text);
		padding: 0;
		cursor: pointer;
	}

	.segmented button.glyph {
		font-size: 1.1rem;
		line-height: 1;
	}

	.segmented button:hover:not(:disabled) {
		background: var(--surface-2);
	}

	.segmented button.active {
		background: var(--surface-2);
		border-color: var(--accent);
		color: var(--accent);
	}

	.segmented button:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.note-glyph {
		width: 20px;
		height: 20px;
		fill: currentColor;
		stroke: none;
	}

	.note-glyph .hollow {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
	}

	.note-glyph .stem {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.6;
		stroke-linecap: round;
	}

	.edit-notice {
		flex: 0 0 auto;
		margin: 0;
		padding: 0.4rem 0.75rem;
		font-size: 0.8125rem;
		color: var(--text-muted);
		border-bottom: 1px solid var(--border);
	}

	.edit-notice--error {
		color: var(--danger);
	}

	/* Deliberately NOT `position: absolute` -- an absolutely-positioned
	   scroll wrapper would itself become the containing block for the zoom
	   pill's own `position: absolute` below, defeating the whole point (the
	   pill would go right back to scrolling with it). Plain in-flow sizing
	   (the rest of `.pane-score`'s column, under the edit bar) is enough. */
	.pane-score-scroll {
		flex: 1;
		min-height: 0;
		overflow: auto;
	}

	/* `EngineScoreView`'s own built-in zoom controls (a full-width bar, sticky to
	   the top of whatever scrolls it, with its own bordered/tinted button
	   styling) are hidden here -- `.zoom-pill` below substitutes for it, a
	   direct copy of `PdfView.svelte`'s own `.zoom-controls`/button/
	   `.zoom-level` rules, driving `EngineScoreView`'s already-bindable `zoom`
	   prop instead of fighting its built-in styling with `!important`
	   overrides. See this component's script-block comment for the fuller
	   reasoning. */
	.pane-score :global(.zoom-controls) {
		display: none;
	}

	.zoom-pill {
		position: absolute;
		right: 0.75rem;
		bottom: 0.75rem;
		display: flex;
		gap: 2px;
		padding: 3px;
		background: var(--surface);
		border: 1px solid var(--border);
		border-radius: var(--radius-full);
		box-shadow: var(--shadow);
		z-index: 2;
	}

	.zoom-pill button {
		min-width: 2.125rem;
		border: none;
		background: transparent;
		color: var(--text);
		padding: 0.4rem 0.6rem;
		border-radius: var(--radius-full);
		font-size: 0.875rem;
		font-weight: 700;
		cursor: pointer;
	}

	.zoom-pill button:hover:not(:disabled) {
		background: var(--surface-2);
	}

	.zoom-pill button:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.zoom-pill .zoom-level {
		min-width: 3.5rem;
		text-align: center;
		font-variant-numeric: tabular-nums;
	}
</style>
