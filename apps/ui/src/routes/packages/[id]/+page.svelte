<script lang="ts">
import { confirm } from '@ui-sdk/svelte/alert-dialog';
import { Button } from '@ui-sdk/svelte/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/svelte/collapsible';
import { Select, SelectContent, SelectTrigger, SelectValue } from '@ui-sdk/svelte/select';
import { onMount } from 'svelte';
import { enhance } from '$app/forms';
import { invalidateAll } from '$app/navigation';

let { data, form } = $props();
const pkg = $derived(data.pkg);
const terminal = $derived(['COMPLETED', 'FAILED', 'CANCELLED'].includes(pkg.state));
const escalation = $derived(
  pkg.escalation_context_json as { last?: { log_path?: string; log_tail?: string } } | null,
);

onMount(() => {
  const t = setInterval(invalidateAll, 5000);
  return () => clearInterval(t);
});

const json = (v: unknown) => JSON.stringify(v, null, 2);
const artifact = (path: string) => `/artifacts/${path.split('/artifacts/')[1] ?? ''}`;
</script>

<h1>{pkg.title} <span class="state {pkg.state}">{pkg.state}</span></h1>
<p>
  <code>{pkg.id}</code> · Branch <code>{pkg.branch_name ?? '–'}</code> → <code>{pkg.target_branch}</code><br />
  Worktree <code>{pkg.worktree_path ?? '–'}</code>
  {#if pkg.pr_url?.startsWith('https://')}<br /><a href={pkg.pr_url} rel="noopener noreferrer">PR #{pkg.pr_number}</a>{/if}
  {#if pkg.approved_by}<br />Freigegeben von {pkg.approved_by}{/if}
</p>

{#if form?.error}<p role="alert" class="error">{form.error}</p>{/if}

{#if !terminal}
  <section class="actions">
    {#if pkg.state === 'AWAITING_HUMAN_APPROVAL'}
      <form method="POST" action="?/approve" use:enhance><Button type="submit">Approve</Button></form>
    {/if}
    {#if pkg.state === 'ESCALATED'}
      <form method="POST" action="?/retry" use:enhance>
        <input name="note" placeholder="Notiz für den Coder (optional)" aria-label="Notiz für Retry" />
        <Button type="submit">Retry</Button>
      </form>
    {/if}
    <form method="POST" action="?/reset" use:enhance>
      <Select
        name="to"
        required
        defaultValue="READY"
        items={[
          { value: 'READY', label: 'READY (frischer Branch)' },
          { value: 'IMPLEMENTING', label: 'IMPLEMENTING (Branch behalten)' },
        ]}
      >
        <SelectTrigger aria-label="Reset-Ziel"><SelectValue /></SelectTrigger>
        <SelectContent />
      </Select>
      <input name="note" placeholder="Notiz (optional)" aria-label="Notiz für Reset" />
      <Button type="submit">Reset</Button>
    </form>
    <form
      method="POST"
      action="?/abort"
      use:enhance={async ({ cancel }) => {
        const ok = await confirm({
          title: 'Paket abbrechen?',
          description: 'Das Paket geht nach CANCELLED und wird nicht mehr bearbeitet.',
          confirmLabel: 'Abbrechen',
          cancelLabel: 'Zurück',
        });
        if (!ok) cancel();
      }}
    >
      <Button type="submit">Abort</Button>
    </form>
  </section>
{/if}

{#if escalation && (pkg.state === 'ESCALATED' || pkg.state === 'FAILED')}
  <h2>Eskalation</h2>
  {#if escalation.last?.log_path}<p><a href={artifact(escalation.last.log_path)}>Volles Log</a></p>{/if}
  {#if escalation.last?.log_tail}<pre>{escalation.last.log_tail}</pre>{/if}
  <pre>{json({ ...escalation, last: { ...escalation.last, log_tail: undefined } })}</pre>
{/if}

<h2>git diff --stat</h2>
{#if data.diff}
  <table>
    <tbody>
      {#each data.diff.files as f}
        <tr><td><code>{f.path}</code></td><td>+{f.added}</td><td>−{f.deleted}</td></tr>
      {/each}
    </tbody>
    <tfoot><tr><td>{data.diff.files.length} Dateien</td><td colspan="2">{data.diff.lines} Zeilen</td></tr></tfoot>
  </table>
{:else}
  <p>Kein Worktree vorhanden.</p>
{/if}

{#if data.reviews.length}
  <h2>Security-Reviews</h2>
  <table>
    <thead><tr><th>Runde</th><th>Status</th><th>Findings</th></tr></thead>
    <tbody>
      {#each data.reviews as r (r.id)}
        <tr>
          <td>{r.review_round}</td>
          <td>{r.status}</td>
          <td>{#if r.findings_json.length}<pre>{json(r.findings_json)}</pre>{:else}–{/if}</td>
        </tr>
      {/each}
    </tbody>
  </table>
{/if}

<h2>Transitions</h2>
<table>
  <thead><tr><th>Zeit</th><th>Übergang</th><th>Grund</th><th>Actor</th><th>Zusammenfassung</th></tr></thead>
  <tbody>
    {#each data.transitions.toReversed() as t (t.id)}
      <tr>
        <td>{new Date(t.created_at).toLocaleString('de-DE')}</td>
        <td>{t.from_state ?? '∅'} → <span class="state {t.to_state}">{t.to_state}</span></td>
        <td><code>{t.reason_code}</code></td>
        <td>{t.actor}</td>
        <td>
          {t.summary ?? ''}
          {#if Object.keys(t.context_payload_json ?? {}).length}
            <Collapsible>
              <CollapsibleTrigger>Kontext</CollapsibleTrigger>
              <CollapsiblePanel><pre>{json(t.context_payload_json)}</pre></CollapsiblePanel>
            </Collapsible>
          {/if}
        </td>
      </tr>
    {/each}
  </tbody>
</table>

<style>
  .actions { display: flex; gap: 1rem; flex-wrap: wrap; align-items: center; margin: 1rem 0; }
  .actions form { display: flex; gap: 0.5rem; align-items: center; }
  .error { color: #a00; }
</style>
