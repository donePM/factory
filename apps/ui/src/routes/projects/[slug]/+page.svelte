<script lang="ts">
import { Button } from '@ui-sdk/svelte/button';
import { Checkbox, CheckboxIndicator } from '@ui-sdk/svelte/checkbox';
import { Select, SelectContent, SelectTrigger, SelectValue } from '@ui-sdk/svelte/select';
import { Textarea } from '@ui-sdk/svelte/textarea';
import { enhance } from '$app/forms';

let { data, form } = $props();
const p = $derived(data.project);
const json = (v: unknown) => JSON.stringify(v ?? {}, null, 2);
</script>

<h1>{p.name} <code>{p.slug}</code></h1>
<p>
  Repo <code>{p.repo_url}</code> → <code>{p.default_branch}</code> ·
  <a href="/?project={p.slug}">Pakete</a>
</p>

{#if form?.error}<p role="alert" class="error">{form.error}</p>{/if}

<h2>Commands und Policy</h2>
<p>Gilt ab dem nächsten Step eines Pakets. Ungültiges JSON oder ungültige Werte werden abgelehnt; unbekannte Policy-Felder werden ignoriert.</p>
<form method="POST" action="?/project" use:enhance={() => async ({ update }) => update({ reset: false })} class="grid">
  <label>commands_json<Textarea name="commands" rows={14} defaultValue={json(p.commands_json)} /></label>
  <label>policy_json<Textarea name="policy" rows={14} defaultValue={json(p.policy_json)} /></label>
  <div><Button type="submit">Speichern</Button></div>
</form>

<h2>Ingest-Sources</h2>
<p>Zugangsdaten gehören in die Worker-ENV, nie in die Config einer Source.</p>
{#each data.sources as s (s.id)}
  <form method="POST" action="?/source" use:enhance={() => async ({ update }) => update({ reset: false })} class="source">
    <input type="hidden" name="id" value={s.id} />
    <h3>
      {s.source_type}
      <small>Cursor <code>{s.sync_cursor ?? '–'}</code>{#if s.last_synced_at}, zuletzt {new Date(s.last_synced_at).toLocaleString('de-DE')}{/if}</small>
    </h3>
    <div class="grid">
      <label>config_json<Textarea name="config" rows={5} defaultValue={json(s.config_json)} /></label>
      <label>ownership_rules_json<Textarea name="ownership" rows={5} defaultValue={json(s.ownership_rules_json)} /></label>
    </div>
    <label class="inline"><Checkbox name="enabled" defaultChecked={s.is_enabled}><CheckboxIndicator /></Checkbox> aktiv</label>
    <Button type="submit">Source speichern</Button>
  </form>
{:else}
  <p>Keine Sources. Ohne Source entstehen Pakete nur per CLI.</p>
{/each}

<h3>Source hinzufügen</h3>
<form method="POST" action="?/addSource" use:enhance class="source">
  <Select name="type" required items={data.sourceTypes.map((t) => ({ value: t, label: t }))}>
    <SelectTrigger aria-label="Source-Typ"><SelectValue placeholder="Typ wählen" /></SelectTrigger>
    <SelectContent />
  </Select>
  <div class="grid">
    <label>config_json<Textarea name="config" rows={4} placeholder={'{"project_key": "ABC"} für jira, {} für GitHub'} /></label>
    <label>ownership_rules_json<Textarea name="ownership" rows={4} placeholder={'{"required_labels": ["factory"]}'} /></label>
  </div>
  <Button type="submit">Hinzufügen</Button>
</form>

<style>
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr)); gap: 1rem; }
  label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; }
  label.inline { flex-direction: row; align-items: center; }
  form :global(textarea) { font: 0.8rem ui-monospace, monospace; }
  .source { border: 1px solid #8884; border-radius: 0.5rem; padding: 0.75rem 1rem; margin-bottom: 1rem; display: flex; flex-direction: column; gap: 0.5rem; }
  .source h3 { margin: 0; font-size: 1rem; }
  small { font-weight: 400; color: #888; }
  .error { color: #a00; }
</style>
