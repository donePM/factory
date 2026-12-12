<script lang="ts">
import { isFailure as bad } from '@factory/app/api';
import { Button } from '@ui-sdk/svelte/button';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/svelte/collapsible';
import { Field, FieldLabel } from '@ui-sdk/svelte/field';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/svelte/radio';
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/svelte/tabs';
import { Textarea } from '@ui-sdk/svelte/textarea';
import {
  Timeline,
  TimelineConnector,
  TimelineDescription,
  TimelineItem,
  TimelineMarker,
  TimelineTime,
  TimelineTitle,
} from '@ui-sdk/svelte/timeline';
import { onMount } from 'svelte';
import Crumbs from '#lib/Crumbs.svelte';
import { ago, clock, i18n, type Key, reason, reviewer, step, t, tk } from '#lib/i18n.svelte.ts';
import { enhance } from '$app/forms';
import { invalidateAll } from '$app/navigation';

let { data, form } = $props();
const pkg = $derived(data.pkg);
const stage = $derived(data.stage.key);
const ended = $derived(data.stage.kind === 'end');

type Choice = 'retry' | 'merge' | 'merged' | 'reset' | 'abort';
let choice = $state<Choice>('retry');
const REDO = ['READY', 'IMPLEMENTING'] as const;
let redo = $state<(typeof REDO)[number]>('READY');
let done = $state<Choice | 'approve' | null>(null);
const OPTIONS: { key: Choice; tag?: Key }[] = $derived([
  { key: 'retry', tag: 'pkg.recommended' },
  ...(pkg.branch_name ? [{ key: 'merge' as const }, { key: 'merged' as const }] : []),
  { key: 'reset' },
  { key: 'abort', tag: 'pkg.final' },
]);

onMount(() => {
  const i = setInterval(invalidateAll, 3000);
  return () => clearInterval(i);
});

let tab = $state('history');
const at = $derived(data.main.indexOf(stage) + 1);
// Known codes get a plain sentence; others show the worker's own summary.
const label = (code: string, summary: string | null) => {
  const r = tk(`reason.${code}`, 'reason.other', { n: data.round });
  return r === t('reason.other') ? (summary ?? code) : r;
};
// Milestones get a large marker; problems are amber, the rest are small steps.
const kind = (to: string, code: string) =>
  to === 'COMPLETED'
    ? 'ok'
    : bad(code) || to === 'ESCALATED' || to === 'FAILED' || to === 'AWAITING_HUMAN_APPROVAL'
      ? 'warn'
      : to === 'IMPLEMENTING'
        ? 'round'
        : 'step';
const day = (d: Date | string) =>
  new Date(d).toLocaleDateString(i18n.lang === 'de' ? 'de-DE' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
// Today shows the clock only, older steps their date too.
const when = (d: Date | string) =>
  new Date(d).toDateString() === new Date().toDateString() ? clock(d) : `${day(d)}, ${clock(d)}`;
const sum = (steps: { tokens_used: number | null }[]) => steps.reduce((n, s) => n + (s.tokens_used ?? 0), 0);
// One mark per stage a round went through, in order; bad if any of its steps failed.
const marks = (steps: { ended: string; reason_code: string }[]) => {
  const m = new Map<string, boolean>();
  for (const s of steps)
    if (s.ended !== 'ready')
      m.set(s.ended, (m.get(s.ended) ?? false) || bad(s.reason_code) || s.ended === 'escalated');
  return [...m].map(([stage, bad]) => ({ stage, bad }));
};
const json = (v: unknown) => JSON.stringify(v, null, 2);
const num = (n: number) => n.toLocaleString(i18n.lang === 'de' ? 'de-DE' : 'en-GB');
const artifact = (path: string) => `/artifacts/${path.split('/artifacts/')[1] ?? ''}`;
const view = (path: string) => `/log/${path.split('/artifacts/')[1] ?? ''}`;
const after =
  (c: typeof done) =>
  () =>
  async ({ result, update }: { result: { type: string }; update: () => Promise<void> }) => {
    if (result.type === 'success') done = c;
    await update();
  };
// GitHub-like status pills for the packages this one waits for.
const DEP_ICON = { done: '✓', run: '●', human: '!', stop: '✕', wait: '○' } as const;
const depState = (d: { stage: string; kind: string }): keyof typeof DEP_ICON =>
  d.stage === 'done' || d.stage === 'split'
    ? 'done'
    : d.kind === 'human'
      ? 'human'
      : d.kind === 'end'
        ? 'stop'
        : d.stage === 'ready'
          ? 'wait'
          : 'run';
</script>

{#snippet meter(name: string, value: number, max: number, text: string)}
  <div class="meter">
    <span>{name}</span><span class:over={value >= max}>{text}</span>
    <span class="meter-track"><span class:over={value >= max} style:width="{Math.min(100, (value / max) * 100)}%"></span></span>
  </div>
{/snippet}

{#snippet findingList(list: typeof data.findings)}
  <ol class="findings">
    {#each list as f, i (i)}
      <li>
        <strong>{f.description ?? f.category ?? f.fix_hint ?? '–'}</strong>{#if f.severity} <small>{f.severity}</small>{/if}
        {#if f.fix_hint && (f.description || f.category)}<p>{f.fix_hint}</p>{/if}
        <small>{[f.reviewer && reviewer(f.reviewer), f.file && (f.line ? `${f.file}:${f.line}` : f.file)].filter(Boolean).join(' · ')}</small>
      </li>
    {/each}
  </ol>
{/snippet}

<Crumbs trail={[{ label: pkg.title }]} />
<header class="head">
  <div class="headline">
    <h1>{pkg.title}</h1>
    <p class="chips">
      {#if data.stage.kind === 'human'}<span class="pill amber">{t('pkg.decide')}</span>
      {:else}<span class="pill">{t(`stage.${stage}` as Key)}</span>{/if}
      {#if data.round}<span class="pill">{t('pkg.roundOf', { n: data.round, max: data.roundBudget })}</span>{/if}
      <span class="pill">{t('pkg.tokens', { n: num(pkg.tokens_used) })} · ${pkg.cost_usd.toFixed(2)}</span>
    </p>
  </div>
  {#if at > 0}
    <span class="bar-track" role="progressbar" aria-valuemin="0" aria-valuemax={data.main.length} aria-valuenow={at} aria-label={t('active.step', { i: at, n: data.main.length, label: t(`stage.${stage}` as Key) })}>
      {#each data.main as _, i (i)}<span class:done={i < at - 1} class:now={i === at - 1} class:still={!data.active}></span>{/each}
    </span>
  {/if}
</header>

{#if form?.error}<p role="alert" class="error">{form.error}</p>{/if}
{#if done}<p role="status" class="ok">{t(`pkg.ok.${done}` as Key)}</p>{/if}

{#if stage === 'escalated'}
  <section class="situation" aria-label={t('pkg.now')}>
    <div>
      <small>{t('pkg.what')}</small>
      <p>{reason(stage, data.why)}</p>
    </div>
    {#if data.cause}
      <div>
        <small>{t('pkg.causeTitle')}</small>
        <code>{data.cause}</code>
      </div>
    {/if}
  </section>
{/if}

<div class="cols">
  <div>
    {#if stage === 'escalated'}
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
          {#if choice === 'merge' || choice === 'merged'}
            <!-- no note: the AI does not run again -->
          {:else if choice === 'abort'}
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
      {#if pkg.state === 'CANCELLED'}
        <section class="card">
          <h2>{t('pkg.merged')}</h2>
          <p class="muted">{t('pkg.merged.hint')}</p>
          <form method="POST" action="?/merged" use:enhance={after('merged')}><Button type="submit">{t('pkg.confirm.merged')}</Button></form>
        </section>
      {/if}
    {/if}

    {#if data.findings.length && !ended}
      <section class="card">
        <h2>{t('pkg.findings', { n: data.findings.length })}</h2>
        {@render findingList(data.findings)}
      </section>
    {/if}

    {#if !ended && stage !== 'escalated'}
      <section class="card">
        <Collapsible>
          <CollapsibleTrigger>{t('pkg.redo')}</CollapsibleTrigger>
          <CollapsiblePanel>
            <p class="small">{t('pkg.redoHint')}</p>
            <form method="POST" action="?/reset" use:enhance class="stack">
              <RadioGroup name="to" class="options" aria-label={t('pkg.redo')} bind:value={redo}>
                {#each REDO as to (to)}
                  {#if to === 'READY' || pkg.branch_name}
                    <label class="option" class:on={redo === to}>
                      <Radio value={to}><RadioIndicator /></Radio>
                      <span>
                        <strong>{t(`pkg.redo.${to}` as Key)}</strong>
                        <small>{t(`pkg.redo.${to}.hint` as Key)}</small>
                      </span>
                    </label>
                  {/if}
                {/each}
              </RadioGroup>
              <Field>
                <FieldLabel>{t('pkg.note')}</FieldLabel>
                <Textarea name="note" rows={2} placeholder={t('pkg.notePlaceholder')} />
              </Field>
              <Button type="submit">{t('pkg.redoGo')}</Button>
            </form>
          </CollapsiblePanel>
        </Collapsible>
        <Collapsible>
          <CollapsibleTrigger>{t('pkg.abort')}</CollapsibleTrigger>
          <CollapsiblePanel>
            <p class="small">{t('pkg.abort.hint')}</p>
            <form method="POST" action="?/abort" use:enhance={after('abort')} class="stack">
              {#if data.dependents.length}
                <p class="warn">{t('pkg.dependents', { n: data.dependents.length, titles: data.dependents.join(', ') })}</p>
              {/if}
              <Button type="submit">{t('pkg.confirm.abort')}</Button>
            </form>
          </CollapsiblePanel>
        </Collapsible>
      </section>
    {/if}

    <Tabs bind:value={tab}>
      <TabsList class="tabs">
        <TabsTab value="history">{t('hist.title')} <small>{t('pkg.rounds', { n: data.groups[0]?.to ?? 0 })}</small></TabsTab>
        <TabsTab value="code">{t('pkg.patch')} {#if data.diff}<small>{t('pkg.files', { n: data.diff.files.length })} · +{data.diff.files.reduce((n, f) => n + f.added, 0)} −{data.diff.files.reduce((n, f) => n + f.deleted, 0)}</small>{/if}</TabsTab>
        <TabsTab value="logs">{t('pkg.logs')} <small>{data.logs.length}</small></TabsTab>
        <TabsTab value="task">{t('pkg.task')}</TabsTab>
        <TabsTab value="tech">{t('pkg.tech')}</TabsTab>
      </TabsList>

      <TabsPanel value="history" class="panel">
        {#each data.groups as g, gi (g.from)}
          <details class="card round" class:bad={!!g.failure} open={gi === 0}>
            <summary>
              <strong>{g.from === 0 ? t('pkg.start') : g.from === g.to ? t('pkg.round', { n: g.from }) : t('pkg.roundSpan', { a: g.from, b: g.to })}</strong>
              <span class="marks">
                {#each marks(g.steps) as m (m.stage)}<span class="mark" class:bad={m.bad}>{t(`stage.${m.stage}` as Key)} {m.bad ? '✕' : '✓'}</span>{/each}
              </span>
              {#if g.to > g.from && g.failure}<span class="muted small">{t('pkg.sameFailure', { n: g.to - g.from + 1 })}</span>{/if}
              <span class="when">{when(g.steps.at(-1)?.created_at ?? pkg.created_at)}{#if sum(g.steps)} · {t('pkg.tokens', { n: num(sum(g.steps)) })}{/if}</span>
            </summary>
            <Timeline class="history" aria-label={t('hist.title')}>
              {#each g.steps.toReversed() as h, i (h.id)}
                {@const k = kind(h.to_state, h.reason_code)}
                {@const p = h.context_payload_json as { notes?: string; log_tail?: string; log_path?: string; log_paths?: string[] } | null}
                <TimelineItem value={h.id} status="complete" class={k}>
                  <TimelineMarker class="marker">{#if k === 'ok'}✓{:else if k === 'warn'}!{/if}</TimelineMarker>
                  {#if i < g.steps.length - 1}<TimelineConnector class="line" />{/if}
                  <div class="body">
                    <TimelineTitle class="title">{t(`stage.${h.stage}` as Key)}</TimelineTitle>
                    <TimelineTime datetime={new Date(h.created_at).toISOString()} class="time">{when(h.created_at)} · {h.actor}{#if h.tokens_used} · {t('pkg.tokens', { n: num(h.tokens_used) })}{/if}</TimelineTime>
                    <TimelineDescription class="desc">{label(h.reason_code, h.summary)}</TimelineDescription>
                    {#if h.findings.length}{@render findingList(h.findings)}{/if}
                    {#if p?.notes}
                      <details class="cause">
                        <summary>{t('pkg.notes')}</summary>
                        <p class="notes">{p.notes}</p>
                      </details>
                    {/if}
                    {#if p?.log_tail}<pre class="tail">{p.log_tail}</pre>{/if}
                    {#each [p?.log_path, ...(p?.log_paths ?? [])].filter((l) => !!l) as l (l)}
                      <a class="logref" href={view(l as string)}>{t('pkg.log')}: {(l as string).split('/').at(-1)}</a>
                    {/each}
                    <code class="tech">{h.from_state ?? '∅'} → {h.to_state} · {h.reason_code}</code>
                  </div>
                </TimelineItem>
              {/each}
            </Timeline>
          </details>
        {/each}
      </TabsPanel>

      <TabsPanel value="code" class="panel">
        {#if data.patch}
          <pre class="patch">{#each data.patch.split('\n') as line, i (i)}<span class={line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') ? 'file' : line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''}>{line || ' '}</span>{/each}</pre>
        {:else}
          <p class="muted">{t('pkg.noWorktree')}</p>
        {/if}
      </TabsPanel>

      <TabsPanel value="logs" class="panel">
        {#if data.logs.length}
          <ul class="logs">
            {#each data.logs as f (f)}<li><a href="/log/pkg-{pkg.id}/{f}">{f}</a></li>{/each}
          </ul>
        {:else}
          <p class="muted">{t('pkg.noLogs')}</p>
        {/if}
      </TabsPanel>

      <TabsPanel value="task" class="panel">
        {#if pkg.slice_brief_markdown}<h3>{t('pkg.brief')}</h3><pre class="text">{pkg.slice_brief_markdown}</pre>{/if}
        {#if pkg.execution_plan_markdown}<h3>{t('pkg.plan')}</h3><pre class="text">{pkg.execution_plan_markdown}</pre>{/if}
        {#if pkg.scope_hints_json.length}<h3>{t('pkg.scope')}</h3><ul>{#each pkg.scope_hints_json as s (s)}<li><code>{s}</code></li>{/each}</ul>{/if}
        {#if !pkg.slice_brief_markdown && !pkg.execution_plan_markdown && !pkg.scope_hints_json.length}<p class="muted">{t('pkg.noTask')}</p>{/if}
      </TabsPanel>

      <TabsPanel value="tech" class="panel">
        <p class="small">
          <code>{pkg.id}</code> · <span class="state {pkg.state}">{pkg.state}</span> · Branch <code>{pkg.branch_name ?? '–'}</code> → <code>{pkg.target_branch}</code>
          {#if pkg.pr_url?.startsWith('https://')} · <a href={pkg.pr_url} rel="noopener noreferrer">PR #{pkg.pr_number}</a>{/if}
          {#if pkg.approved_by} · {t('pkg.approvedBy', { who: pkg.approved_by })}{/if}
        </p>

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
                    {#if a?.log_path} · <a href={view(a.log_path)}>Log</a>{/if}
                    {#if a?.a11y_path} · <a href={artifact(a.a11y_path)}>a11y</a>{/if}
                  </td>
                  <td>{r.status}</td>
                  <td>{#if r.findings_json.length}<pre>{json(r.findings_json)}</pre>{:else}–{/if}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </TabsPanel>
    </Tabs>
  </div>

  <aside>
    {#if data.dependsOn.length}
      <section class="card">
        <h2>{t('pkg.dependsOn')}</h2>
        <ul class="deps">
          {#each data.dependsOn as d (d.id)}
            {@const s = depState(d)}
            <li>
              <a href="/packages/{d.id}">{d.title}</a>
              <span class="pill {s}"><span aria-hidden="true">{DEP_ICON[s]}</span> {t(`stage.${d.stage}` as Key)}</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}
    <section class="card">
      <h2>{t('pkg.facts')}</h2>
      <dl class="facts">
        <dt>Branch</dt><dd><code>{pkg.branch_name ?? '–'}</code></dd>
        {#if pkg.pr_url?.startsWith('https://')}<dt>PR</dt><dd><a href={pkg.pr_url} rel="noopener noreferrer">#{pkg.pr_number}</a></dd>{/if}
        {#if pkg.lease_owner}<dt>Worker</dt><dd>{pkg.lease_owner}</dd>{/if}
        <dt>{t('pkg.since')}</dt><dd>{ago(pkg.created_at)}</dd>
      </dl>
    </section>
    <section class="card">
      <h2>{t('pkg.budgets')}</h2>
      {@render meter(t('pkg.roundsLabel'), data.round, data.roundBudget, `${data.round} / ${data.roundBudget}`)}
      {#if data.tokenBudget}
        {@render meter(t('pkg.tokensLabel'), pkg.tokens_used, data.tokenBudget, `${num(pkg.tokens_used)} / ${num(data.tokenBudget)}`)}
      {/if}
      <p class="muted small">{t('pkg.usage', { tokens: num(pkg.tokens_used), cost: pkg.cost_usd.toFixed(2) })}</p>
    </section>
    {#if data.diff?.files.length}
      <section class="card">
        <h2>{t('pkg.diff')}</h2>
        <ul class="files">
          {#each data.diff.files as f (f.path)}<li><code>{f.path}</code><span><span class="add">+{f.added}</span> <span class="del">−{f.deleted}</span></span></li>{/each}
        </ul>
      </section>
    {/if}
  </aside>
</div>

<style>
  .head { display: flex; gap: 1rem; align-items: flex-end; flex-wrap: wrap; margin-bottom: 1rem; }
  .head h1 { margin: 0 0 0.4rem; }
  .chips { display: flex; gap: 0.4rem; flex-wrap: wrap; margin: 0; }
  .situation { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); gap: 1rem; padding: 0.9rem 1.2rem; margin-bottom: 1rem; border-radius: 0.8rem; border: 1px solid var(--amber-line); background: var(--amber-bg); color: var(--amber-text); }
  @media (max-width: 700px) { .situation { grid-template-columns: 1fr; } }
  .situation small { font-size: 0.72rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; }
  .situation p { margin: 0.2rem 0 0; }
  .situation code { display: block; margin-top: 0.2rem; font-size: 0.85rem; white-space: pre-wrap; overflow-wrap: anywhere; }
  :global(.tabs) { display: flex; gap: 0.2rem; flex-wrap: wrap; border-bottom: 1px solid var(--line); margin-bottom: 1rem; }
  :global(.tabs [data-slot='tabs-tab']), :global(.tabs [role='tab']) { padding: 0.5rem 0.8rem; border: 0; border-bottom: 2px solid transparent; background: none; color: var(--muted); font: inherit; cursor: pointer; }
  :global(.tabs [aria-selected='true']) { color: inherit; border-bottom-color: var(--blue); font-weight: 600; }
  :global(.tabs small) { color: var(--faint); font-weight: 400; margin-left: 0.2rem; }
  .round { padding: 0; }
  .round > summary { display: flex; gap: 0.8rem; align-items: center; flex-wrap: wrap; padding: 0.8rem 1.2rem; cursor: pointer; }
  .round[open] > summary { border-bottom: 1px solid var(--line); margin-bottom: 0.8rem; }
  .round > :global(.history) { padding: 0 1.2rem; }
  .marks { display: flex; gap: 0.3rem; flex-wrap: wrap; }
  .mark { font-size: 0.75rem; padding: 0.05rem 0.5rem; border-radius: 99rem; color: var(--green-text); background: var(--green-bg); }
  .mark.bad { color: var(--amber-text); background: var(--amber-bg); }
  .when { margin-left: auto; font-size: 0.8rem; color: var(--faint); }
  .logs { margin: 0; padding-left: 1.2rem; display: grid; gap: 0.3rem; font-family: var(--mono, monospace); font-size: 0.85rem; }
  .text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.85rem; }
  .facts { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0.3rem 0.8rem; margin: 0; font-size: 0.85rem; }
  .facts dt { color: var(--muted); }
  .facts dd { margin: 0; overflow-wrap: anywhere; }
  .meter { display: grid; grid-template-columns: 1fr auto; gap: 0.25rem; margin-bottom: 0.7rem; font-size: 0.85rem; }
  .meter-track { grid-column: 1 / -1; height: 6px; border-radius: 3px; background: var(--line2); overflow: hidden; }
  .meter-track span { display: block; height: 100%; background: var(--blue); }
  .meter .over { color: var(--amber); }
  .meter-track span.over { background: var(--amber); }
  .files { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.3rem; font-size: 0.8rem; }
  .files li { display: flex; justify-content: space-between; gap: 0.5rem; }
  .files code { overflow-wrap: anywhere; }
  .files .add { color: var(--green); }
  .files .del { color: var(--red); }
  .bar-track { display: flex; gap: 4px; margin-left: auto; width: 14rem; }
  .bar-track span { flex: 1; height: 6px; border-radius: 3px; background: var(--line2); }
  .bar-track span.done { background: var(--blue); }
  /* The running step: a light sweeps back and forth; while it waits, it stays half lit. */
  .bar-track span.now { background: linear-gradient(90deg, var(--line2) 20%, var(--blue) 50%, var(--line2) 80%); background-size: 300% 100%; animation: sweep 1.4s ease-in-out infinite alternate; }
  .bar-track span.now.still { background: var(--blue); opacity: 0.45; animation: none; }
  @keyframes sweep { from { background-position: 100% 0; } to { background-position: 0 0; } }
  @media (prefers-reduced-motion: reduce) { .bar-track span.now { animation: none; background: var(--blue); opacity: 0.45; } }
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
  .deps { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.6rem; }
  .deps li { display: grid; gap: 0.3rem; justify-items: start; }
  .pill { display: inline-flex; gap: 0.35rem; align-items: center; padding: 0.1rem 0.6rem; border-radius: 999px; font-size: 0.8rem; font-weight: 600; border: 1px solid var(--line); color: var(--muted); }
  .pill.done { color: var(--green-text); border-color: var(--green-line); background: var(--green-bg); }
  .pill.run { color: var(--blue-text); border-color: var(--blue); background: var(--blue-tint); }
  .pill.human { color: var(--amber); border-color: var(--amber-line); background: var(--amber-bg); }
  .pill.stop { color: var(--red, #f87171); border-color: currentColor; }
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
  .card :global(.history) { display: flex; flex-direction: column; }
  .day { grid-column: 1 / -1; margin: 0.2rem 0 0.7rem 2.75rem; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--faint); }
  .card :global(.history [data-slot='timeline-item']) { position: relative; display: grid; grid-template-columns: 2rem minmax(0, 1fr); column-gap: 0.75rem; padding-bottom: 1.1rem; border-radius: 8px; }
  .card :global(.history [data-slot='timeline-item']:focus-visible) { outline: 2px solid var(--blue); outline-offset: 4px; }
  .card :global(.marker) { justify-self: center; z-index: 1; width: 0.75rem; height: 0.75rem; margin-top: 0.4rem; border-radius: 50%; background: var(--faint); }
  .card :global(.ok .marker), .card :global(.warn .marker), .card :global(.round .marker) { width: 2rem; height: 2rem; margin-top: 0; display: grid; place-items: center; font-weight: 700; font-size: 0.9rem; border: 2px solid; }
  .card :global(.ok .marker) { background: var(--green-bg); border-color: var(--green); color: var(--green); }
  .card :global(.warn .marker) { background: var(--amber-bg); border-color: var(--amber); color: var(--amber); }
  .card :global(.round .marker) { background: var(--blue-tint); border-color: var(--blue); }
  .card :global(.line) { position: absolute; left: calc(1rem - 1px); top: 0.6rem; bottom: -0.6rem; width: 2px; background: var(--line); }
  .body { grid-column: 2; display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 0.6rem; padding-top: 0.2rem; }
  .card :global(.title) { font-weight: 600; }
  .card :global(.time) { color: var(--faint); font-size: 0.8rem; }
  .card :global(.desc) { flex-basis: 100%; color: var(--muted); }
  .card :global(.warn .desc) { margin-top: 0.35rem; padding: 0.55rem 0.75rem; border-radius: 10px; background: var(--amber-bg); border: 1px solid var(--amber-line); color: var(--amber-text); }
  .tech { flex-basis: 100%; margin-top: 0.2rem; font-size: 0.72rem; color: var(--faint); }
  h3 { font-size: 0.95rem; margin: 1rem 0 0.4rem; }
  .patch { font-size: 0.8rem; line-height: 1.45; overflow-x: auto; }
  .patch span { display: block; white-space: pre; }
  .patch .add { background: color-mix(in srgb, #2a7 18%, transparent); }
  .patch .del { background: color-mix(in srgb, #d33 18%, transparent); }
  .patch .hunk { color: var(--blue); }
  .patch .file { font-weight: 600; }
  .cause summary { cursor: pointer; font-size: 0.85rem; color: var(--blue); }
  .cause .notes { white-space: pre-wrap; font-size: 0.85rem; }
  .tail { flex-basis: 100%; font-size: 0.75rem; max-height: 16rem; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
  .logref { display: block; font-size: 0.85rem; }
</style>
