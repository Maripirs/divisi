<script lang="ts">
	import type { BlockViewProps } from '../types';
	import type { TextConfig } from '.';
	import RichText from './RichText.svelte';

	let { config }: BlockViewProps<TextConfig> = $props();
</script>

<RichText source={config.text} />
