<script lang="ts">
import { Button } from '@ui-sdk/svelte/button';
import { onMount } from 'svelte';
import Crumbs from '#lib/Crumbs.svelte';
import { t } from '#lib/i18n.svelte.ts';
import { enhance } from '$app/forms';
import { invalidateAll } from '$app/navigation';

let { data, form } = $props();

onMount(() => {
  const t = setInterval(invalidateAll, 5000);
  return () => clearInterval(t);
});
</script>

<Crumbs trail={[{ label: t('nav.suggestions') }]} />
<h1>Gruppierungsvorschläge</h1>
<p>Die Items eines offenen Vorschlags werden bis zu 24 h zurückgehalten. Annehmen bündelt sie in ein Paket, Verwerfen gibt sie einzeln frei.</p>

{#if form?.error}<p role="alert" class="error">{form.error}</p>{/if}

<table>
  <thead><tr><th>Projekt</th><th>Begründung</th><th>Items</th><th>Erstellt</th><th></th></tr></thead>
  <tbody>
    {#each data.suggestions as s (s.id)}
      <tr>
        <td><a href="/projects/{s.project_slug}">{s.project_slug}</a></td>
        <td>{s.rationale}</td>
        <td>
          <ul>
            {#each s.items as i (i.id)}
              <li>
                {#if i.external_url?.startsWith('https://')}<a href={i.external_url} rel="noopener noreferrer">{i.title}</a>{:else}{i.title}{/if}
                <span class="state">{i.status}</span>
              </li>
            {/each}
          </ul>
        </td>
        <td>{new Date(s.created_at).toLocaleString('de-DE')}</td>
        <td class="actions">
          <form method="POST" action="?/accept" use:enhance>
            <input type="hidden" name="id" value={s.id} />
            <Button type="submit">Annehmen</Button>
          </form>
          <form method="POST" action="?/dismiss" use:enhance>
            <input type="hidden" name="id" value={s.id} />
            <Button type="submit">Verwerfen</Button>
          </form>
        </td>
      </tr>
    {:else}
      <tr><td colspan="5">Keine offenen Vorschläge.</td></tr>
    {/each}
  </tbody>
</table>

<style>
  .actions { display: flex; gap: 0.5rem; }
  ul { margin: 0; padding-left: 1rem; }
  .error { color: #a00; }
</style>
