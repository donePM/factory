<script lang="ts">
import { Button } from '@ui-sdk/svelte/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/svelte/collapsible';
import { Field, FieldLabel } from '@ui-sdk/svelte/field';
import { Input } from '@ui-sdk/svelte/input';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/svelte/radio';
import { Select, SelectContent, SelectTrigger, SelectValue } from '@ui-sdk/svelte/select';
import { Textarea } from '@ui-sdk/svelte/textarea';
import { onMount } from 'svelte';
import { ago, clock, type Key, reason, reviewer, step, t, tk } from '#lib/i18n.svelte.ts';
import { back } from '#lib/nav.svelte.ts';
import { enhance } from '$app/forms';
import { invalidateAll } from '$app/navigation';

let { data, form } = $props();
const pkg = $derived(data.pkg);
const stage = $derived(data.stage.key);
const ended = $derived(data.stage.kind === 'end');
const escalation = $derived(
  pkg.escalation_context_json as { last?: { log_path?: string; log_tail?: string } } | null,
);

type Choice = 'retry' | 'reset' | 'abort';
let choice = $state<Choice>('retry');
let done = $state<Choice | 'approve' | null>(null);
const OPTIONS: { key: Choice; tag?: Key }[] = [
  { key: 'retry', tag: 'pkg.recommended' },
  { key: 'reset' },
  { key: 'abort', tag: 'pkg.final' },
];

onMount(() => {
  const i = setInterval(invalidateAll, 3000);
  return () => clearInterval(i);
});

// A step ended badly when its reason code names a failure; everything else counts as passed.
const bad = (code: string) => /FAIL|CHANGES|EXHAUSTED|TIMEOUT|CONFLICT|NOT_FOUND|INVALID|ESCALAT/.test(code);
const upcoming = $derived(data.main.slice(data.main.indexOf(stage) + 1));
// Known codes get a plain sentence; others show the worker's own summary.
const label = (code: string, summary: string | null) => {
  const r = tk(`reason.${code}`, 'reason.other', { n: data.round });
  return r === t('reason.other') ? (summary ?? code) : r;
};
const json = (v: unknown) => JSON.stringify(v, null, 2);
const artifact = (path: string) => `/artifacts/${path.split('/artifacts/')[1] ?? ''}`;
const after =
  (c: typeof done) =>
  () =>
  async ({ result, update }: { result: { type: string }; update: () => Promise<void> }) => {
    if (result.type === 'success') done = c;
    await update();
  };
</script>

<p><a href={back.home} class="back">← {t('pkg.back')}</a></p>
<h1>
  {pkg.title}
  {#if data.stage.kind === 'human'}<span class="pill amber">{t('pkg.decide')}</span>
  {:else}<span class="pill">{t(`stage.${stage}` as Key)}</span>{/if}
</h1>

{#if form?.error}<p role="alert" class="error">{form.error}</p>{/if}
{#if done}<p role="status" class="ok">{t(`pkg.ok.${done}` as Key)}</p>{/if}

<div class="cols">
  <div>
    {#if stage === 'escalated'}
      <section class="card amber">
        <h2>{t('pkg.what')}</h2>
        <p>{reason(stage, data.why)}</p>
      </section>

      <section class="card">
        <h2>{t('pkg.todo')}</h2>
        <RadioGroup class="options" aria-label={t('pkg.todo')} bind:value={choice}>
          {#each OPTIONS as o (o.key)}
            <label class="option" class:danger={o.key === 'abort'} class:on={choice === o.key}>
              <Radio value={o.key}><RadioIndicator /></Radio>
              <span>
                <strong>{t(`pkg.${o.key}` as Key)}</strong>
                {#if o.tag}<span class="tag">{t(o.tag)}</span>{/if}
                <small>{t(`pkg.${o.key}.hint` as Key)}</small>
              </span>
            </label>
          {/each}
        </RadioGroup>
        <form method="POST" action="?/{choice}" use:enhance={after(choice)} class="stack">
          {#if choice === 'reset'}<input type="hidden" name="to" value="READY" />{/if}
          {#if choice === 'abort'}
            {#if data.dependents.length}
              <p class="warn">{t('pkg.dependents', { n: data.dependents.length, titles: data.dependents.join(', ') })}</p>
            {/if}
          {:else}
            <Field>
              <FieldLabel>{t('pkg.note')}</FieldLabel>
              <Textarea name="note" rows={3} placeholder={t('pkg.notePlaceholder')} />
            </Field>
          {/if}
          <Button type="submit">{t(`pkg.confirm.${choice}` as Key)}</Button>
        </form>
      </section>
    {:else if stage === 'approve'}
      <section class="card amber">
        <h2>{t('pkg.approveTitle')}</h2>
        <p>{reason(stage, data.why)}</p>
        <form method="POST" action="?/approve" use:enhance={after('approve')}><Button type="submit">{t('pkg.approve')}</Button></form>
      </section>
    {:else}
      <section class="card" class:busy={data.active} aria-live="polite">
        <h2>
          {#if data.active}<span class="pulse" aria-hidden="true"></span>{/if}
          {t(`stage.${stage}` as Key)}
          <small>{t(data.active ? 'pkg.status.running' : ended ? 'pkg.status.ended' : 'pkg.status.waiting')}</small>
        </h2>
        <p class="muted">{t(`stage.${stage}.hint` as Key)}</p>
        {#if data.live?.lines.length}
          <ol class="activity">
            {#each [...data.live.lines].reverse() as s, i (i)}<li class:latest={i === 0}>{step(s)}</li>{/each}
          </ol>
          <p class="muted small">{clock(data.live.at)}</p>
        {/if}
      </section>
    {/if}

    {#if data.findings.length && !ended}
      <section class="card">
        <h2>{t('pkg.findings', { n: data.findings.length })}</h2>
        <ol class="findings">
          {#each data.findings as f, i (i)}
            <li>
              <strong>{f.description ?? f.fix_hint ?? '–'}</strong>
              {#if f.fix_hint && f.description}<p>{f.fix_hint}</p>{/if}
              <small>{f.reviewer ? reviewer(f.reviewer) : ''}{f.file ? ` · ${f.file}` : ''}</small>
            </li>
          {/each}
        </ol>
      </section>
    {/if}

    <Collapsible>
      <CollapsibleTrigger>{t('pkg.tech')}</CollapsibleTrigger>
      <CollapsiblePanel>
        <p class="small">
          <code>{pkg.id}</code> · <span class="state {pkg.state}">{pkg.state}</span> · Branch <code>{pkg.branch_name ?? '–'}</code> → <code>{pkg.target_branch}</code>
          {#if pkg.pr_url?.startsWith('https://')} · <a href={pkg.pr_url} rel="noopener noreferrer">PR #{pkg.pr_number}</a>{/if}
          {#if pkg.approved_by} · {t('pkg.approvedBy', { who: pkg.approved_by })}{/if}
        </p>

        {#if !ended}
          <h3>{t('pkg.advancedReset')}</h3>
          <form method="POST" action="?/reset" use:enhance class="row">
            <Select name="to" required defaultValue="IMPLEMENTING" items={[{ value: 'READY', label: 'READY' }, { value: 'IMPLEMENTING', label: 'IMPLEMENTING' }]}>
              <SelectTrigger aria-label={t('pkg.advancedReset')}><SelectValue /></SelectTrigger>
              <SelectContent />
            </Select>
            <Input name="note" aria-label={t('pkg.note')} placeholder={t('pkg.note')} />
            <Button type="submit">Reset</Button>
          </form>
        {/if}

        {#if stage === 'escalated'}
          <h3>{t('pkg.workbench')}</h3>
          <Collapsible>
            <CollapsibleTrigger>{t('pkg.rescope')}</CollapsibleTrigger>
            <CollapsiblePanel>
              <form method="POST" action="?/rescope" use:enhance class="stack">
                <Textarea name="plan" rows={12} aria-label={t('pkg.rescope')} required defaultValue={pkg.execution_plan_markdown ?? ''} />
                <Button type="submit">{t('pkg.rescopeGo')}</Button>
              </form>
            </CollapsiblePanel>
          </Collapsible>
          <Collapsible>
            <CollapsibleTrigger>{t('pkg.split')}</CollapsibleTrigger>
            <CollapsiblePanel>
              <form method="POST" action="?/split" use:enhance class="stack">
                <p class="small">{t('pkg.splitHelp')}</p>
                <Textarea name="slices" rows={10} aria-label={t('pkg.split')} required />
                <Button type="submit">{t('pkg.splitGo')}</Button>
              </form>
            </CollapsiblePanel>
          </Collapsible>
          {#if pkg.branch_name}
            <Collapsible>
              <CollapsibleTrigger>{t('pkg.manual')}</CollapsibleTrigger>
              <CollapsiblePanel>
                <p class="small">{t('pkg.manualHelp')}</p>
                <pre>git fetch origin {pkg.branch_name} && git switch {pkg.branch_name}</pre>
                <form method="POST" action="?/resume" use:enhance><Button type="submit">{t('pkg.manualGo')}</Button></form>
              </CollapsiblePanel>
            </Collapsible>
          {/if}
        {/if}

        {#if escalation?.last?.log_tail}
          {#if escalation.last.log_path}<p><a href={artifact(escalation.last.log_path)}>{t('pkg.log')}</a></p>{/if}
          <pre>{escalation.last.log_tail}</pre>
        {/if}

        <h3>{t('pkg.diff')}</h3>
        {#if data.diff}
          <table>
            <tbody>
              {#each data.diff.files as f (f.path)}
                <tr><td><code>{f.path}</code></td><td>+{f.added}</td><td>−{f.deleted}</td></tr>
              {/each}
            </tbody>
            <tfoot><tr><td>{t('pkg.files', { n: data.diff.files.length })}</td><td colspan="2">{t('pkg.lines', { n: data.diff.lines })}</td></tr></tfoot>
          </table>
        {:else}
          <p class="muted">{t('pkg.noWorktree')}</p>
        {/if}

        {#if data.reviews.length}
          <h3>{t('pkg.reviews')}</h3>
          <table>
            <tbody>
              {#each data.reviews as r (r.id)}
                {@const a = r.artifacts_json as { log_path?: string; a11y_path?: string }}
                <tr>
                  <td>{r.review_round}</td>
                  <td>
                    {reviewer(r.reviewer_type)}
                    {#if a?.log_path} · <a href={artifact(a.log_path)}>Log</a>{/if}
                    {#if a?.a11y_path} · <a href={artifact(a.a11y_path)}>a11y</a>{/if}
                  </td>
                  <td>{r.status}</td>
                  <td>{#if r.findings_json.length}<pre>{json(r.findings_json)}</pre>{:else}–{/if}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}

        <h3>{t('pkg.transitions')}</h3>
        <table>
          <tbody>
            {#each data.transitions.toReversed() as tr (tr.id)}
              <tr>
                <td>{new Date(tr.created_at).toLocaleString()}</td>
                <td>{tr.from_state ?? '∅'} → <span class="state {tr.to_state}">{tr.to_state}</span></td>
                <td><code>{tr.reason_code}</code></td>
                <td>{tr.actor}</td>
                <td>{tr.summary ?? ''}</td>
              </tr>
            {/each}
          </tbody>
        </table>
      </CollapsiblePanel>
    </Collapsible>
  </div>

  <aside class="card">
    <h2>{t('pkg.journey')}</h2>
    <ol class="journey">
      {#each data.journey as j, i (j.id)}
        {#if j.roundStart}<li class="round">{t('pkg.round', { n: data.journey.slice(0, i + 1).filter((x) => x.roundStart).length })}</li>{/if}
        <li class:bad={bad(j.code)}>
          <strong>{t(`stage.${j.stage}` as Key)}</strong>
          <small>{label(j.code, j.summary)}</small>
          <time datetime={new Date(j.at).toISOString()}>{ago(j.at)}</time>
        </li>
      {/each}
      {#if data.stage.kind === 'human'}
        <li class="now amber"><strong>{t('pkg.waitsForYou')}</strong></li>
      {:else if !ended}
        <li class="now"><strong>{t('pkg.now')}: {t(`stage.${stage}` as Key)}</strong></li>
      {/if}
      {#if !ended}
        {#each upcoming as u (u)}<li class="later">{t(`stage.${u}` as Key)}</li>{/each}
      {/if}
    </ol>
  </aside>
</div>

<style>
  .back { color: var(--muted); text-decoration: none; }
  h1 { display: flex; gap: 0.8rem; align-items: center; flex-wrap: wrap; }
  .pill { font-size: 0.8rem; font-weight: 600; padding: 0.2rem 0.6rem; border-radius: 99rem; border: 1px solid var(--line); color: var(--muted); }
  .pill.amber { color: var(--amber-text); border-color: var(--amber-line); background: var(--amber-bg); }
  .cols { display: grid; grid-template-columns: minmax(0, 1fr) 22rem; gap: 1.2rem; align-items: start; }
  @media (max-width: 1000px) { .cols { grid-template-columns: 1fr; } }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 0.8rem; padding: 1rem 1.2rem; margin-bottom: 1rem; }
  .card.amber { border-color: var(--amber); }
  .card.busy { border-color: var(--blue); }
  .card h2 { font-size: 1.05rem; margin: 0 0 0.5rem; display: flex; gap: 0.6rem; align-items: center; }
  .card h2 small { font-weight: 400; color: var(--muted); font-size: 0.85rem; }
  .muted { color: var(--muted); }
  .small { font-size: 0.85rem; }
  .error { color: var(--red); }
  .ok { color: var(--green); }
  .warn { color: var(--amber); }
  .card :global(.options) { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.6rem; margin-bottom: 0.8rem; }
  @media (max-width: 700px) { .card :global(.options) { grid-template-columns: 1fr; } }
  .option { display: flex; gap: 0.6rem; align-items: flex-start; padding: 0.8rem; border-radius: 0.6rem; border: 1px solid var(--line); background: var(--panel); cursor: pointer; }
  .option > span { display: flex; flex-direction: column; gap: 0.3rem; }
  .option.on { border-color: var(--blue); box-shadow: 0 0 0 1px var(--blue); }
  .option.danger.on { border-color: var(--red); box-shadow: 0 0 0 1px var(--red); }
  .option small { color: var(--muted); }
  .tag { font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
  .stack { display: flex; flex-direction: column; gap: 0.5rem; }
  .row { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
  .findings { margin: 0; padding-left: 1.2rem; display: flex; flex-direction: column; gap: 0.6rem; }
  .findings p { margin: 0.2rem 0; color: var(--muted); }
  .findings small { color: var(--faint); }
  .activity { margin: 0.6rem 0 0; padding-left: 1.2rem; font-size: 0.85rem; color: var(--muted); }
  .activity li.latest { color: var(--blue); font-weight: 600; }
  .journey { list-style: none; margin: 0; padding: 0 0 0 1rem; border-left: 2px solid var(--line); display: flex; flex-direction: column; gap: 0.7rem; }
  .journey li { position: relative; display: flex; flex-direction: column; font-size: 0.9rem; }
  .journey li::before { content: ''; position: absolute; left: -1.38rem; top: 0.3rem; width: 0.6rem; height: 0.6rem; border-radius: 50%; background: var(--green); }
  .journey li.bad::before { background: var(--red); }
  .journey li.now::before { background: var(--blue); }
  .journey li.now.amber::before { background: var(--amber); }
  .journey li.now.amber { color: var(--amber); }
  .journey li.later { color: var(--faint); }
  .journey li.later::before { background: var(--line); }
  .journey li.round { font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--blue); }
  .journey li.round::before { display: none; }
  .journey small { color: var(--muted); display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .journey time { font-size: 0.75rem; color: var(--faint); }
  h3 { font-size: 0.95rem; margin: 1rem 0 0.4rem; }
</style>
