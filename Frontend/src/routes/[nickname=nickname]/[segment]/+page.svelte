<script lang="ts">
	import NicknameGate from '$lib/components/NicknameGate.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
</script>

<NicknameGate gate={data.gate} unlockError={form?.unlockError ?? null} />
