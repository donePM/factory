<script lang="ts">
import { Select, SelectContent, SelectTrigger, SelectValue } from '@ui-sdk/svelte/select';
import { onMount } from 'svelte';
import { goto, invalidateAll } from '$app/navigation';

let { data } = $props();

onMount(() => {
  const t = setInterval(invalidateAll, 5000);
  return () => clearInterval(t);
});

const age = (d: Date) => {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};
</script>

<p class="filter">
  <Select
    items={[{ value: '', label: 'alle Projekte' }, ...data.projects.map((p) => ({ value: p, label: p }))]}
    value={data.filter.project}
    onValueChange={(v) => goto(`?project=${v ?? ''}${data.filter.state ? `&state=${data.filter.state}` : ''}`)}
  >
    <SelectTrigger aria-label="Projekt"><SelectValue /></SelectTrigger>
    <SelectContent />
  </Select>
  {#if data.filter.state}<a href="?project={data.filter.project}">State-Filter {data.filter.state} entfernen</a>{/if}
</p>

<table>
  <thead><tr><th>Paket</th><th>Projekt</th><th>State</th><th>Titel</th><th>Zähler</th><th>Geändert</th></tr></thead>
  <tbody>
    {#each data.packages as p (p.id)}
      <tr>
        <td><a href="/packages/{p.id}"><code>{p.id.slice(0, 8)}</code></a></td>
        <td>{p.project}</td>
        <td><a class="state {p.state}" href="?project={data.filter.project}&state={p.state}">{p.state}</a></td>
        <td>{p.title}</td>
        <td><code>{Object.entries(p.counters ?? {}).map(([k, v]) => `${k}:${v}`).join(' ')}</code></td>
        <td title={new Date(p.updated_at).toISOString()}>{age(p.updated_at)}</td>
      </tr>
    {:else}
      <tr><td colspan="6">Keine Pakete.</td></tr>
    {/each}
  </tbody>
</table>
