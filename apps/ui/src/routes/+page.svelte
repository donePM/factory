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

<section class="tiles">
  {#each data.status as s (s.id)}
    <article>
      <h2><a href="/projects/{s.slug}">{s.slug}</a></h2>
      <dl>
        <dt><a href="?project={s.slug}">aktiv</a></dt><dd>{s.active}</dd>
        <dt><a href="?project={s.slug}&state=AWAITING_HUMAN_APPROVAL">wartet</a></dt><dd class:hot={s.waiting > 0}>{s.waiting}</dd>
        <dt><a href="?project={s.slug}&state=ESCALATED">eskaliert</a></dt><dd class:hot={s.escalated > 0}>{s.escalated}</dd>
        <dt><a href="/suggestions">Vorschläge</a></dt><dd>{s.suggestions}</dd>
        <dt>Outbox</dt><dd class:hot={s.outbox_failed > 0} title="offen / fehlgeschlagen">{s.outbox_pending} / {s.outbox_failed}</dd>
      </dl>
      {#if !s.active && !s.waiting && !s.escalated}<p class="idle">nichts zu tun</p>{/if}
    </article>
  {/each}
</section>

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

<style>
  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: 1rem; margin-bottom: 1.5rem; }
  .tiles article { border: 1px solid #8884; border-radius: 0.5rem; padding: 0.75rem 1rem; }
  .tiles h2 { font-size: 1rem; margin: 0 0 0.5rem; }
  .tiles dl { display: grid; grid-template-columns: 1fr auto; gap: 0.2rem 1rem; margin: 0; }
  .tiles dd { margin: 0; font-variant-numeric: tabular-nums; text-align: right; }
  .tiles dd.hot { color: #c33; font-weight: 600; }
  .idle { color: #888; margin: 0.5rem 0 0; font-size: 0.85rem; }
</style>
