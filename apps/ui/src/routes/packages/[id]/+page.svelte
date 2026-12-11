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
  const t = setInterval(invalidateAll, 3000);
  return () => clearInterval(t);
});

const SPLIT_EXAMPLE = 'Erster Teil\nfiles: src/a.ts\nWas zu tun ist\n---\nZweiter Teil\n…';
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

<section class="now" class:busy={data.active} aria-live="polite">
  <h2>
    {#if data.active}<span class="pulse" aria-hidden="true"></span>{/if}
    {data.stage.kind === 'human' ? '👤 ' : ''}{data.stage.label}
    <small>{data.active ? 'läuft gerade' : terminal ? 'abgeschlossen' : 'wartet'}</small>
  </h2>
  <p>{data.stage.hint}</p>
  {#if data.live?.lines.length}
    <h3>Was die KI zuletzt getan hat <small>({new Date(data.live.at).toLocaleTimeString('de-DE')})</small></h3>
    <ol class="activity">
      {#each [...data.live.lines].reverse() as line, i (i)}<li class:latest={i === 0}>{line}</li>{/each}
    </ol>
  {/if}
</section>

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

{#if pkg.state === 'ESCALATED'}
  <h2>Workbench</h2>
  <Collapsible>
    <CollapsibleTrigger>Plan anpassen (Rescope)</CollapsibleTrigger>
    <CollapsiblePanel>
      <form method="POST" action="?/rescope" use:enhance class="stack">
        <textarea name="plan" rows="12" aria-label="Neuer Plan" required>{pkg.execution_plan_markdown ?? ''}</textarea>
        <Button type="submit">Mit diesem Plan nach READY</Button>
      </form>
    </CollapsiblePanel>
  </Collapsible>
  <Collapsible>
    <CollapsibleTrigger>Aufteilen (Split)</CollapsibleTrigger>
    <CollapsiblePanel>
      <form method="POST" action="?/split" use:enhance class="stack">
        <p>Blöcke mit <code>---</code> trennen. Erste Zeile ist der Titel, optional eine Zeile <code>files: a, b</code>.</p>
        <textarea name="slices" rows="10" aria-label="Teilpakete" required placeholder={SPLIT_EXAMPLE}></textarea>
        <Button type="submit">Aufteilen, dieses Paket abbrechen</Button>
      </form>
    </CollapsiblePanel>
  </Collapsible>
  {#if pkg.branch_name}
    <Collapsible>
      <CollapsibleTrigger>Manuell fixen</CollapsibleTrigger>
      <CollapsiblePanel>
        <p>Fix auf den Branch pushen, dann übernehmen. Der Worker verifiziert und integriert den gepushten Stand.</p>
        <pre>git fetch origin {pkg.branch_name} && git switch {pkg.branch_name}</pre>
        <form method="POST" action="?/resume" use:enhance><Button type="submit">Fix übernehmen</Button></form>
      </CollapsiblePanel>
    </Collapsible>
  {/if}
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
  <h2>Reviews</h2>
  <table>
    <thead><tr><th>Runde</th><th>Reviewer</th><th>Status</th><th>Findings</th></tr></thead>
    <tbody>
      {#each data.reviews as r (r.id)}
        {@const a = r.artifacts_json as { log_path?: string; a11y_path?: string }}
        <tr>
          <td>{r.review_round}</td>
          <td>
            {r.reviewer_type}
            {#if a?.log_path}<br /><a href={artifact(a.log_path)}>Log</a>{/if}
            {#if a?.a11y_path}<br /><a href={artifact(a.a11y_path)}>a11y-Report</a>{/if}
          </td>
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
  .stack { display: flex; flex-direction: column; gap: 0.5rem; max-width: 48rem; }
  textarea { font: 0.85rem ui-monospace, monospace; }
  .now { border: 1px solid #8884; border-radius: 0.6rem; padding: 0.8rem 1rem; margin: 1rem 0; }
  .now.busy { border-color: #2b5fd9; background: #2b5fd90a; }
  .now h2 { font-size: 1.05rem; margin: 0; display: flex; gap: 0.6rem; align-items: center; }
  .now h2 small, .now h3 small { font-weight: 400; color: #777; font-size: 0.85rem; }
  .now p { margin: 0.3rem 0 0; color: #666; }
  .now h3 { font-size: 0.9rem; margin: 0.9rem 0 0.3rem; }
  .activity { margin: 0; padding-left: 1.2rem; max-height: 16rem; overflow: auto; font-size: 0.85rem; color: #555; }
  .activity li.latest { color: #2b5fd9; font-weight: 600; }
  .pulse { width: 0.65rem; height: 0.65rem; border-radius: 50%; background: #2b5fd9; animation: pulse 1.4s ease-out infinite; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 #2b5fd9aa; } 100% { box-shadow: 0 0 0 0.6rem #2b5fd900; } }
  @media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
</style>
