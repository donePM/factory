<script lang="ts">
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/svelte/collapsible';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/svelte/segmented-control';
import { onMount } from 'svelte';
import { ago, clock, type Key, reason, step, t } from '#lib/i18n.svelte.ts';
import { back } from '#lib/nav.svelte.ts';
import { goto, invalidateAll } from '$app/navigation';
import { page } from '$app/state';

let { data } = $props();

onMount(() => {
  const timer = setInterval(invalidateAll, 3000);
  return () => clearInterval(timer);
});

const label = (k: string) => t(`stage.${k}` as Key);
const hint = (k: string) => t(`stage.${k}.hint` as Key);
const kind = $derived(Object.fromEntries(data.flow.map((f) => [f.key, f.kind])));
const track = $derived([...data.main, 'done']);
const ALL = '*';
$effect(() => {
  back.home = page.url.pathname + page.url.search;
});
// Filters stay where they are: no scroll to the top, focus kept.
const go = (over: Partial<typeof data.filter>) => goto(href(over), { reset: false });

const href = (over: Partial<typeof data.filter>) => {
  const q = new URLSearchParams(Object.entries({ ...data.filter, ...over }).filter(([, v]) => v));
  if (q.get('view') === 'flow') q.delete('view');
  return `?${q}`;
};
const dot = (stage: string, col: string) => {
  const at = track.indexOf(stage);
  const i = track.indexOf(col);
  // shortcut: a waiting or stopped task shows no position on the track; the status column names it.
  if (at < 0) return 'none';
  return i < at ? 'past' : i === at ? (stage === 'done' ? 'past' : 'now') : 'next';
};
const status = (p: { active: boolean; stage: string }) =>
  p.active ? t('list.running') : kind[p.stage] === 'end' ? t('list.ended') : t('list.waiting');
</script>

{#snippet tasks(list: typeof data.lanes.now)}
  <ul class="tasks">
    {#each list as p (p.id)}
      <li>
        <a href="/packages/{p.id}" class:live={p.active} class:hot={kind[p.stage] === 'human'}>
          <span class="proj">{p.project}</span>
          <span class="title">{p.title}</span>
          <span class="where">{label(p.stage)} · {status(p)} · {ago(p.since)}</span>
        </a>
      </li>
    {:else}
      <li class="empty">{t('list.empty')}</li>
    {/each}
  </ul>
{/snippet}

{#snippet station(k: string, n: string, row: number, cls = '')}
  <div
    class="st {cls}"
    class:busy={data.running[k]}
    class:hot={kind[k] === 'human' && data.counts[k] > 0}
    style:grid-row={row}
    aria-label="{label(k)}: {data.counts[k]}"
  >
    <span class="name">{n}{label(k)}</span>
    <small>{hint(k)}</small>
    <span class="count">{data.counts[k]}</span>
    {#if data.running[k]}<span class="pulse" title={t('flow.running')}></span>{/if}
  </div>
{/snippet}

<ul class="kpis">
  <li class="blue"><b>{data.kpi.running}</b> {t('kpi.running')}</li>
  <li class:amber={data.kpi.waiting > 0}><b>{data.kpi.waiting}</b> {t('kpi.waiting')}</li>
  <li><b>{data.kpi.queue}</b> {t('kpi.queue')}</li>
  <li class="green"><b>{data.kpi.week}</b> {t('kpi.week')}</li>
</ul>

<nav class="bar" aria-label="Filter">
  <span class="chips">
    <SegmentedControl
      aria-label={t('home.allProjects')}
      value={data.filter.project || ALL}
      onValueChange={(v) => go({ project: v === ALL ? '' : (v ?? '') })}
    >
      <SegmentedControlIndicator />
      <SegmentedControlItem value={ALL}>{t('home.allProjects')}</SegmentedControlItem>
      {#each data.projects as p (p.slug)}
        <SegmentedControlItem value={p.slug}>{p.slug}{p.open ? ` · ${p.open}` : ''}</SegmentedControlItem>
      {/each}
    </SegmentedControl>
    {#if data.filter.project}<a class="settings" href="/projects/{data.filter.project}">{t('home.settings')} →</a>{/if}
    {#if !data.filter.project && data.hidden.length}<a class="settings" href="/archive">{t('home.archive')} ({data.hidden.length}) →</a>{/if}
  </span>
  <SegmentedControl aria-label="View" value={data.filter.view} onValueChange={(v) => go({ view: v ?? 'flow' })}>
    <SegmentedControlIndicator />
    <SegmentedControlItem value="flow">{t('view.flow')}</SegmentedControlItem>
    <SegmentedControlItem value="track">{t('view.track')}</SegmentedControlItem>
  </SegmentedControl>
</nav>

<div class="cols">
  <div>
    {#if data.filter.view === 'flow'}
      <section class="panel" aria-labelledby="flow-h">
        <h2 id="flow-h">{t('flow.title')}</h2>
        <div class="scroll">
          <div class="diagram">
            {#each data.main as k, i (k)}{@render station(k, `${i + 1} · `, i + 1, 'main')}{/each}
            {@render station('done', '✓ ', data.main.length + 1, 'main end done')}

            <div class="loop" title={t('flow.reworkHint')}><span>↺ {t('flow.rework')}</span></div>

            <div class="edge amber" style:grid-row="3"><span>{t('flow.stuck')} →</span><span>← {t('flow.continue')}</span></div>
            <div class="side-help" style:grid-row="3">
              {@render station('escalated', '', 3, 'human')}
              <span class="down">↓ {t('flow.cancel')}</span>
            </div>
            {@render station('stopped', '', 4, 'side end')}

            <div class="edge" style:grid-row="2"><span>{t('flow.split')} →</span></div>
            {@render station('split', '', 2, 'side end done')}

            <div class="edge" style:grid-row="6"><span>→</span></div>
            <div class="reviewers" style:grid-row="6">
              <div><b>{t('rev.code')}</b><small>{t('rev.codeHint')}</small></div>
              <div><b>{t('rev.ux')}</b><small>{t('rev.uxHint')}</small></div>
            </div>

            <div class="edge amber" style:grid-row="7"><span>{t('flow.risk')} →</span><span>← {t('flow.approved')}</span></div>
            {@render station('approve', '', 7, 'human')}
          </div>
        </div>
      </section>

      <h2 class="list-h">{t('list.packages')}</h2>
      <Collapsible class="lane">
        <CollapsibleTrigger>{t('list.backlog')} <span class="badge">{data.lanes.backlog.length}</span></CollapsibleTrigger>
        <CollapsiblePanel>{@render tasks(data.lanes.backlog)}</CollapsiblePanel>
      </Collapsible>
      {@render tasks(data.lanes.now)}
      <Collapsible class="lane">
        <CollapsibleTrigger>{t('list.finished')} <span class="badge">{data.lanes.ended.length}</span></CollapsibleTrigger>
        <CollapsiblePanel>{@render tasks(data.lanes.ended)}</CollapsiblePanel>
      </Collapsible>
    {:else}
      <section class="panel">
        <table class="track">
          <thead>
            <tr><th>{t('track.task')}</th>{#each track as k (k)}<th title={hint(k)}>{label(k)}</th>{/each}<th>{t('track.state')}</th></tr>
          </thead>
          <tbody>
            {#each [...data.lanes.now, ...data.lanes.backlog] as p (p.id)}
              <tr>
                <td><a href="/packages/{p.id}"><span class="proj">{p.project}</span> {p.title}</a></td>
                {#each track as k (k)}
                  <td class="cell"><span class="tdot {dot(p.stage, k)}" class:pulse={p.active && dot(p.stage, k) === 'now'}></span></td>
                {/each}
                <td class="state-text" class:hot={kind[p.stage] === 'human'}>{label(p.stage)}<br /><small>{ago(p.since)}</small></td>
              </tr>
            {:else}
              <tr><td colspan={track.length + 2}>{t('list.empty')}</td></tr>
            {/each}
          </tbody>
        </table>
        <p class="legend">{t('track.legend')}</p>
      </section>
    {/if}
  </div>

  <aside>
    <section>
      <h2>{t('needs.title')}</h2>
      {#each data.needs as n (n.id)}
        <article class="need">
          <h3>{n.title}</h3>
          <p class="meta">{n.project} · {n.stage === 'approve' ? t('needs.waiting', { since: ago(n.since) }) : t('needs.stuck', { since: ago(n.since) })}</p>
          <p>{reason(n.stage, n.why)}</p>
          <a class="big" href="/packages/{n.id}">{t('needs.decide')}</a>
        </article>
      {:else}
        <p class="quiet">{t('needs.none')}</p>
      {/each}
    </section>

    <section>
      <h2>{t('active.title')}</h2>
      {#each data.busy as b (b.id)}
        <article class="card active">
          <h3><span class="pulse" class:still={!b.active} aria-hidden="true"></span> <a href="/packages/{b.id}">{b.title}</a></h3>
          <p class="meta">
            {b.project} · {b.step > 0 ? t('active.step', { i: b.step, n: data.main.length, label: label(b.stage) }) : label(b.stage)} · {t('active.round', { n: b.round })}{#if !b.active} · {t('active.idle')}{/if}
          </p>
          {#if b.step > 0}
            <div class="bar-track" role="progressbar" aria-valuemin="0" aria-valuemax={data.main.length} aria-valuenow={b.step}>
              {#each data.main as _, i (i)}<span class:done={i < b.step - 1} class:now={i === b.step - 1} class:still={!b.active}></span>{/each}
            </div>
          {/if}
          {#if b.live?.lines.length}
            <p class="doing">{t('active.doing')} <small>({clock(b.live.at)})</small></p>
            <ol class="lines">
              {#each [...b.live.lines].reverse() as s, i (i)}<li class:latest={i === 0}>{step(s)}</li>{/each}
            </ol>
          {/if}
          <a href="/packages/{b.id}">{t('active.log')} →</a>
        </article>
      {:else}
        <p class="quiet">{t('active.none')}</p>
      {/each}
    </section>

    <section>
      <h2>{t('next.title')}</h2>
      <ul class="mini">
        {#each data.next as q (q.id)}
          <li><a href="/packages/{q.id}">{q.title}</a><small>{q.waitsFor ? t('next.waitsFor', { title: q.waitsFor }) : q.sharesFilesWith ? t('next.sharesFiles', { title: q.sharesFilesWith }) : t('next.ready')}</small></li>
        {/each}
        {#each data.incoming as w (w.id)}
          <li class="incoming">{#if w.url}<a href={w.url} target="_blank" rel="noreferrer">{w.title}</a>{:else}{w.title}{/if}<small>{w.inSeconds ? t('next.incoming', { n: w.inSeconds }) : t('next.incomingNow')}</small></li>
        {/each}
        {#if !data.next.length && !data.incoming.length}
          <li class="quiet">{t('next.none')}</li>
        {/if}
      </ul>
    </section>

    {#if data.done.length}
      <section>
        <h2>{t('done.title')}</h2>
        <ul class="mini">
          {#each data.done as d (d.id)}
            <li><a href="/packages/{d.id}"><span class="ok">✓</span> {d.title}</a><small>{d.project} · {ago(d.since)}</small></li>
          {/each}
        </ul>
      </section>
    {/if}
  </aside>
</div>

<style>
  h2 { font-size: 1.15rem; margin: 0 0 0.8rem; }
  h3 { font-size: 1rem; margin: 0; }
  .kpis { list-style: none; padding: 0; margin: 0.5rem 0 1.5rem; display: grid; grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr)); gap: 0.8rem; }
  .kpis li { background: var(--surface); border: 1px solid var(--line2); border-radius: 12px; padding: 0.9rem 1rem; color: var(--muted); font-size: 0.9rem; }
  .kpis b { display: block; font: 700 1.9rem 'Space Grotesk', Inter, sans-serif; color: var(--text); }
  .kpis .blue b { color: var(--blue-text); }
  .kpis .amber { border-color: var(--amber-line); background: var(--amber-bg); }
  .kpis .amber b { color: var(--amber); }
  .kpis .green b { color: var(--green-text); }

  .bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.8rem; margin-bottom: 1.2rem; }
  .chips { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; }
  .settings { color: var(--muted); font-size: 0.9rem; }

  .cols { display: grid; grid-template-columns: minmax(0, 1fr) 24rem; gap: 1.5rem; align-items: start; }
  @media (max-width: 1100px) { .cols { grid-template-columns: 1fr; } }
  .panel { background: var(--panel); border: 1px solid var(--line2); border-radius: 16px; padding: 1.4rem 1.2rem; }
  .scroll { overflow-x: auto; }

  /* The diagram: rework loop | main path | edge labels | side branches. */
  .diagram { display: grid; grid-template-columns: 4.5rem minmax(13rem, 15rem) 6.5rem minmax(12rem, 14rem); grid-auto-rows: minmax(4.6rem, auto); row-gap: 2.2rem; min-width: 38rem; padding: 0.6rem 0; }
  .st { position: relative; grid-column: 2; display: grid; grid-template-columns: 1fr auto; column-gap: 0.6rem; align-content: center; padding: 0.7rem 0.9rem; background: var(--surface); border: 1px solid var(--line); border-radius: 12px; color: var(--text); text-decoration: none; box-sizing: border-box; min-width: 0; }
  .st .name { font-weight: 600; hyphens: auto; overflow-wrap: anywhere; }
  .st small { grid-column: 1; color: var(--muted); font-size: 0.78rem; line-height: 1.3; }
  .st .count { grid-column: 2; grid-row: 1 / 3; align-self: center; min-width: 2rem; text-align: center; padding: 0.15rem 0.5rem; border-radius: 999px; background: var(--panel); border: 1px solid var(--line); font-weight: 700; font-variant-numeric: tabular-nums; }
  .st .pulse { position: absolute; top: -0.3rem; right: -0.3rem; }
  .pulse.still { animation: none; }
  .st.main:not(.end)::after { content: '↓'; position: absolute; left: 50%; top: 100%; transform: translateX(-50%); height: 2.2rem; display: grid; place-items: center; color: var(--faint); font-size: 1.1rem; }
  .st.busy { border-color: var(--blue); background: var(--blue-tint); }
  .st.busy .count { border-color: var(--blue); color: var(--blue-text); }
  .st.human { grid-column: 4; border-style: dashed; border-color: var(--amber-line); }
  .st.hot { border-style: solid; border-color: var(--amber); background: var(--amber-bg); }
  .st.hot .count { border-color: var(--amber); color: var(--amber); }
  .st.done { border-color: var(--green-line); background: var(--green-bg); }
  .st.done .count { color: var(--green-text); border-color: var(--green-line); }
  .st.side { grid-column: 4; opacity: 0.85; }
  .side-help { grid-column: 4; position: relative; display: grid; }
  .side-help .st { grid-row: auto !important; }
  .down { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); height: 2.2rem; display: grid; place-items: center; color: var(--faint); font-size: 0.8rem; white-space: nowrap; }
  .edge { grid-column: 3; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 0.2rem; color: var(--faint); font-size: 0.78rem; text-align: center; }
  .edge.amber { color: var(--amber); }
  .reviewers { grid-column: 4; display: grid; gap: 0.4rem; }
  .reviewers div { display: grid; padding: 0.4rem 0.7rem; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); font-size: 0.85rem; }
  .reviewers small { color: var(--muted); font-size: 0.75rem; }
  .loop { grid-column: 1; grid-row: 3 / 7; margin: 2.3rem 0.4rem 2.3rem 1.2rem; border: 2px dashed var(--blue); border-right: 0; border-radius: 12px 0 0 12px; position: relative; }
  .loop::before { content: '▸'; position: absolute; top: -0.8rem; right: -0.45rem; color: var(--blue); }
  .loop span { position: absolute; top: 50%; left: -0.1rem; transform: translate(-50%, -50%) rotate(-90deg); white-space: nowrap; background: var(--panel); padding: 0 0.4rem; color: var(--blue-text); font-size: 0.8rem; }

  .list-h { margin: 1.6rem 0 0.6rem; }
  :global(.lane) { margin: 0.6rem 0; }
  /* Folded lanes read as a bar, so the waiting and finished packages are easy to find. */
  :global(.lane > [data-slot='collapsible-trigger']) { width: 100%; padding: 0.6rem 0.9rem; border: 1px dashed var(--line); border-radius: 10px; margin-bottom: 0.4rem; }
  .badge { margin-left: 0.4rem; padding: 0.05rem 0.55rem; border-radius: 999px; background: var(--line2); color: var(--muted); font-size: 0.8rem; font-variant-numeric: tabular-nums; }
  .tasks { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.4rem; }
  .tasks a { display: grid; grid-template-columns: auto 1fr auto; gap: 0.7rem; align-items: baseline; padding: 0.6rem 0.9rem; background: var(--surface); border: 1px solid var(--line2); border-radius: 10px; color: var(--text); text-decoration: none; }
  .tasks a:hover { border-color: var(--blue); }
  .tasks a.live { border-color: var(--blue); }
  .tasks a.hot { border-color: var(--amber-line); background: var(--amber-bg); }
  .tasks .where { color: var(--muted); font-size: 0.85rem; white-space: nowrap; }
  .empty, .quiet { color: var(--muted); font-size: 0.9rem; margin: 0; }
  .proj { font-size: 0.75rem; padding: 0.05rem 0.5rem; border-radius: 999px; background: var(--line2); color: var(--muted); }

  .track th { font-size: 0.75rem; font-weight: 500; color: var(--muted); text-align: center; }
  .track th:first-child { text-align: left; }
  .track td.cell { text-align: center; }
  .track a { color: var(--text); text-decoration: none; }
  .tdot { display: inline-block; width: 0.8rem; height: 0.8rem; border-radius: 50%; border: 2px solid var(--faint); box-sizing: border-box; }
  .tdot.past { background: var(--green); border-color: var(--green); }
  .tdot.now { background: var(--blue); border-color: var(--blue); }
  .tdot.none { border-color: var(--line2); }
  .state-text { font-size: 0.85rem; white-space: nowrap; }
  .state-text small { color: var(--muted); }
  .state-text.hot { color: var(--amber); font-weight: 600; }
  .legend { color: var(--muted); font-size: 0.8rem; margin: 0.8rem 0 0; }

  aside { display: grid; gap: 1.6rem; }
  .meta { color: var(--muted); font-size: 0.85rem; margin: 0.2rem 0 0.6rem; }
  .need { background: var(--amber-bg); border: 1px solid var(--amber-line); border-radius: 14px; padding: 1rem 1.1rem; margin-bottom: 0.8rem; }
  .need p:not(.meta) { color: var(--amber-text); margin: 0 0 0.9rem; font-size: 0.92rem; }
  .big { display: block; text-align: center; padding: 0.7rem 1rem; border-radius: 10px; background: var(--amber); color: #1a1206; font-weight: 700; text-decoration: none; }
  .big:hover { color: #1a1206; filter: brightness(1.08); }
  .card { background: var(--surface); border: 1px solid var(--line2); border-radius: 14px; padding: 1rem 1.1rem; margin-bottom: 0.8rem; }
  .card.active { border-color: var(--blue); }
  .card h3 { display: flex; gap: 0.5rem; align-items: center; }
  .card h3 a { color: var(--text); text-decoration: none; }
  .bar-track { display: flex; gap: 4px; margin-bottom: 0.8rem; }
  .bar-track span { flex: 1; height: 6px; border-radius: 3px; background: var(--line2); }
  .bar-track span.done { background: var(--blue); }
  /* The running step: a light sweeps back and forth; while it waits, it stays half lit. */
  .bar-track span.now { background: linear-gradient(90deg, var(--line2) 20%, var(--blue) 50%, var(--line2) 80%); background-size: 300% 100%; animation: sweep 1.4s ease-in-out infinite alternate; }
  .bar-track span.now.still { background: var(--blue); opacity: 0.45; animation: none; }
  @keyframes sweep { from { background-position: 100% 0; } to { background-position: 0 0; } }
  @media (prefers-reduced-motion: reduce) { .bar-track span.now { animation: none; background: var(--blue); opacity: 0.45; } }
  .doing { font-size: 0.8rem; color: var(--muted); margin: 0 0 0.3rem; text-transform: uppercase; letter-spacing: 0.04em; }
  .lines { list-style: none; padding: 0; margin: 0 0 0.8rem; font-size: 0.88rem; color: var(--muted); display: grid; gap: 0.2rem; }
  .lines li { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .lines li.latest { color: var(--blue-text); font-weight: 600; }
  .mini { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.5rem; }
  .mini li { display: grid; padding: 0.55rem 0.8rem; background: var(--surface); border: 1px solid var(--line2); border-radius: 10px; }
  .mini li.incoming { border-style: dashed; background: none; }
  .mini li.quiet { background: none; border: 0; padding: 0; }
  .mini a { color: var(--text); text-decoration: none; }
  .mini small { color: var(--muted); font-size: 0.8rem; }
  .ok { color: var(--green); }
</style>
