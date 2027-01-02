<script lang="ts">
	/** View and Editor of the throwaway type in `blocks.test.ts`. */
	let { config = $bindable() }: { config: unknown } = $props();
</script>

<p>dummy {JSON.stringify(config)}</p>
