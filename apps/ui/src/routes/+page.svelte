<script lang="ts">
import { onMount } from 'svelte';
import { invalidateAll } from '$app/navigation';

let { data } = $props();

onMount(() => {
  const t = setInterval(invalidateAll, 3000);
  return () => clearInterval(t);
});

const main = $derived(data.flow.filter((f) => f.kind === 'main'));
const side = $derived(data.flow.filter((f) => f.kind !== 'main' && f.key !== 'done'));
const done = $derived(data.flow.find((f) => f.key === 'done'));
const byKey = $derived(Object.fromEntries(data.flow.map((f) => [f.key, f])));
const chosen = $derived(data.filter.stage ? byKey[data.filter.stage] : undefined);
// The track: the normal path plus "Fertig".
const track = $derived([...main, ...(done ? [done] : [])]);

const href = (over: Partial<typeof data.filter>) => {
  const q = new URLSearchParams(Object.entries({ ...data.filter, ...over }).filter(([, v]) => v));
  if (q.get('view') === 'flow') q.delete('view');
  return `?${q}`;
};
const since = (d: Date) => {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  return m < 1
    ? 'gerade eben'
    : m < 60
      ? `seit ${m} Min.`
      : m < 1440
        ? `seit ${Math.round(m / 60)} Std.`
        : `seit ${Math.round(m / 1440)} Tagen`;
};
const dot = (stage: string, col: string) => {
  const at = track.findIndex((t) => t.key === stage);
  const i = track.findIndex((t) => t.key === col);
  // shortcut: a waiting or stopped task shows no position on the track; the label names its state.
  if (at < 0) return 'none';
  return i < at ? 'past' : i === at ? (stage === 'done' ? 'past' : 'now') : 'next';
};
</script>

<p class="intro">
  So arbeitet die Factory: Jede Aufgabe läuft von links nach rechts durch diese Stationen. Die KI erledigt sie
  selbstständig; nur bei <b>Freigabe</b> und <b>Braucht Hilfe</b> bist du gefragt. Klick auf eine Station, um ihre Aufgaben zu sehen.
</p>

<nav class="bar" aria-label="Filter">
  <span class="chips">
    <a class:on={!data.filter.project} href={href({ project: '' })}>Alle Projekte</a>
    {#each data.projects as p (p)}<a class:on={data.filter.project === p} href={href({ project: p })}>{p}</a>{/each}
  </span>
  <span class="chips">
    <a class:on={data.filter.view === 'flow'} href={href({ view: 'flow' })}>Ablauf</a>
    <a class:on={data.filter.view === 'track'} href={href({ view: 'track' })}>Pro Aufgabe</a>
  </span>
</nav>

{#if data.filter.view === 'flow'}
  <ol class="flow">
    {#each main as s, i (s.key)}
      <li>
        <a class="station" class:on={data.filter.stage === s.key} class:busy={data.running[s.key]} href={href({ stage: data.filter.stage === s.key ? '' : s.key })} title={s.hint}>
          <span class="n">{i + 1}</span>
          <strong>{s.label}</strong>
          <span class="count">{data.counts[s.key]}</span>
          <small>{s.hint}</small>
          {#if data.running[s.key]}<span class="pulse" aria-label="läuft gerade"></span>{/if}
        </a>
      </li>
    {/each}
    {#if done}
      <li>
        <a class="station end done" class:on={data.filter.stage === 'done'} href={href({ stage: data.filter.stage === 'done' ? '' : 'done' })} title={done.hint}>
          <span class="n">✓</span><strong>{done.label}</strong><span class="count">{data.counts.done}</span><small>{done.hint}</small>
        </a>
      </li>
    {/if}
  </ol>
  <p class="loop">↺ Fällt ein Test oder ein Gutachten durch, geht die Aufgabe automatisch zurück zu <b>Umsetzen</b>.</p>
  <ul class="side">
    {#each side as s (s.key)}
      <li>
        <a class="station {s.kind}" class:on={data.filter.stage === s.key} class:hot={s.kind === 'human' && data.counts[s.key] > 0} href={href({ stage: data.filter.stage === s.key ? '' : s.key })} title={s.hint}>
          <strong>{s.kind === 'human' ? '👤 ' : ''}{s.label}</strong><span class="count">{data.counts[s.key]}</span><small>{s.hint}</small>
        </a>
      </li>
    {/each}
  </ul>

  <h2>
    {chosen ? chosen.label : 'In Arbeit'}
    {#if chosen}<a class="clear" href={href({ stage: '' })}>alle zeigen</a>{/if}
  </h2>
  {#if chosen}<p class="hint">{chosen.hint}</p>{/if}
  <ul class="tasks">
    {#each data.packages as p (p.id)}
      <li class:active={p.active}>
        <a href="/packages/{p.id}">
          <span class="dot" class:live={p.active} aria-hidden="true"></span>
          <span class="proj">{p.project}</span>
          <span class="title">{p.title}</span>
          <span class="where">{byKey[p.stage]?.label} · {p.active ? 'läuft' : byKey[p.stage]?.kind === 'end' ? 'beendet' : 'wartet'} {since(p.since)}</span>
          {#if p.last}<span class="last">Die KI {p.last}</span>{/if}
        </a>
      </li>
    {:else}
      <li class="empty">Hier ist gerade nichts.</li>
    {/each}
  </ul>
{:else}
  <table class="track">
    <thead>
      <tr><th>Aufgabe</th>{#each track as t (t.key)}<th title={t.hint}>{t.label}</th>{/each}<th>Stand</th></tr>
    </thead>
    <tbody>
      {#each data.packages as p (p.id)}
        <tr>
          <td><a href="/packages/{p.id}"><span class="proj">{p.project}</span> {p.title}</a></td>
          {#each track as t (t.key)}
            <td class="cell"><span class="tdot {dot(p.stage, t.key)}" class:live={p.active && dot(p.stage, t.key) === 'now'}></span></td>
          {/each}
          <td class="state-text" class:hot={byKey[p.stage]?.kind === 'human'}>
            {byKey[p.stage]?.kind === 'human' ? '👤 ' : ''}{byKey[p.stage]?.label}<br /><small>{since(p.since)}</small>
          </td>
        </tr>
      {:else}
        <tr><td colspan={track.length + 2}>Hier ist gerade nichts.</td></tr>
      {/each}
    </tbody>
  </table>
  <p class="hint">● erledigt · <span class="tdot now inline"></span> hier ist die Aufgabe gerade · ○ kommt noch</p>
{/if}

<h2>Projekte</h2>
<section class="tiles">
  {#each data.status as s (s.id)}
    <article>
      <h3><a href="/projects/{s.slug}">{s.slug}</a></h3>
      <dl>
        <dt>in Arbeit</dt><dd>{s.active}</dd>
        <dt><a href={href({ project: s.slug, stage: 'approve' })}>wartet auf Freigabe</a></dt><dd class:hot={s.waiting > 0}>{s.waiting}</dd>
        <dt><a href={href({ project: s.slug, stage: 'escalated' })}>braucht Hilfe</a></dt><dd class:hot={s.escalated > 0}>{s.escalated}</dd>
        <dt><a href="/suggestions">Vorschläge</a></dt><dd>{s.suggestions}</dd>
      </dl>
    </article>
  {/each}
</section>

<style>
  .intro { max-width: 60rem; color: #555; margin-top: 0; }
  .bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; margin: 1rem 0; }
  .chips { display: inline-flex; flex-wrap: wrap; gap: 0.4rem; }
  .chips a { padding: 0.3rem 0.8rem; border: 1px solid #8886; border-radius: 999px; color: inherit; text-decoration: none; font-size: 0.9rem; }
  .chips a.on { background: #2b5fd9; border-color: #2b5fd9; color: #fff; }

  .flow { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr)); gap: 1.4rem; }
  .flow li { position: relative; display: flex; }
  .flow li + li::before { content: '→'; position: absolute; left: -1.15rem; top: 2.2rem; color: #888; }
  .station { position: relative; display: flex; flex-direction: column; gap: 0.2rem; width: 100%; padding: 0.7rem 0.8rem; border: 1px solid #8885; border-radius: 0.6rem; color: inherit; text-decoration: none; background: #8880; transition: border-color 0.15s, background 0.15s; box-sizing: border-box; min-width: 0; }
  .station strong { hyphens: auto; overflow-wrap: anywhere; }
  .station:hover { border-color: #2b5fd9; }
  .station.on { border-color: #2b5fd9; background: #2b5fd914; box-shadow: 0 0 0 1px #2b5fd9; }
  .station.busy { border-color: #2b5fd9; }
  .station .n { font-size: 0.75rem; color: #888; }
  .station .count { font-size: 1.6rem; font-weight: 700; font-variant-numeric: tabular-nums; }
  .station small { color: #777; font-size: 0.75rem; line-height: 1.25; }
  .station.done .count { color: #1e6b2e; }
  .station.hot { border-color: #b7791f; background: #b7791f14; }
  .station.hot .count { color: #b7791f; }
  .pulse { position: absolute; top: 0.7rem; right: 0.7rem; width: 0.7rem; height: 0.7rem; border-radius: 50%; background: #2b5fd9; animation: pulse 1.4s ease-out infinite; }
  @keyframes pulse { 0% { box-shadow: 0 0 0 0 #2b5fd9aa; } 100% { box-shadow: 0 0 0 0.6rem #2b5fd900; } }
  @media (prefers-reduced-motion: reduce) { .pulse, .dot.live, .tdot.live { animation: none; } }
  .loop { color: #777; font-size: 0.85rem; margin: 0.6rem 0 0.8rem; }
  .side { list-style: none; padding: 0; margin: 0 0 1.5rem; display: grid; grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 0.8rem; max-width: 48rem; }

  h2 { font-size: 1.1rem; margin: 1.5rem 0 0.3rem; display: flex; gap: 0.8rem; align-items: baseline; }
  h2 .clear { font-size: 0.85rem; font-weight: 400; }
  .hint { color: #777; font-size: 0.85rem; margin: 0 0 0.6rem; }
  .tasks { list-style: none; padding: 0; margin: 0; display: grid; gap: 0.4rem; }
  .tasks a { display: grid; grid-template-columns: 1rem auto 1fr auto; column-gap: 0.6rem; align-items: baseline; padding: 0.55rem 0.8rem; border: 1px solid #8884; border-radius: 0.5rem; color: inherit; text-decoration: none; }
  .tasks a:hover { border-color: #2b5fd9; }
  .tasks li.active a { border-color: #2b5fd955; background: #2b5fd90a; }
  .tasks .where { color: #777; font-size: 0.85rem; white-space: nowrap; }
  .tasks .last { grid-column: 3 / -1; color: #2b5fd9; font-size: 0.85rem; font-style: italic; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tasks .empty { color: #888; padding: 0.5rem 0; }
  .dot { width: 0.6rem; height: 0.6rem; border-radius: 50%; background: #aaa; align-self: center; }
  .dot.live { background: #2b5fd9; animation: pulse 1.4s ease-out infinite; }
  .proj { font-size: 0.75rem; padding: 0.05rem 0.45rem; border-radius: 999px; background: #8882; color: #555; }
  .title { font-weight: 500; }

  .track th { font-size: 0.75rem; font-weight: 500; color: #777; text-align: center; }
  .track th:first-child { text-align: left; }
  .track td.cell { text-align: center; position: relative; }
  .track td.cell + td.cell::before { content: ''; position: absolute; left: -50%; right: 50%; top: 50%; border-top: 2px solid #8884; z-index: -1; }
  .track a { color: inherit; text-decoration: none; }
  .tdot { display: inline-block; width: 0.8rem; height: 0.8rem; border-radius: 50%; border: 2px solid #aaa; background: transparent; }
  .tdot.past { background: #1e6b2e; border-color: #1e6b2e; }
  .tdot.now { background: #2b5fd9; border-color: #2b5fd9; }
  .tdot.live { animation: pulse 1.4s ease-out infinite; }
  .tdot.none { border-color: #8883; }
  .tdot.inline { width: 0.6rem; height: 0.6rem; vertical-align: middle; }
  .state-text { font-size: 0.85rem; white-space: nowrap; }
  .state-text small { color: #888; }
  .state-text.hot { color: #b7791f; font-weight: 600; }

  .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(15rem, 1fr)); gap: 1rem; }
  .tiles article { border: 1px solid #8884; border-radius: 0.5rem; padding: 0.75rem 1rem; }
  .tiles h3 { font-size: 1rem; margin: 0 0 0.5rem; }
  .tiles dl { display: grid; grid-template-columns: 1fr auto; gap: 0.2rem 1rem; margin: 0; }
  .tiles dd { margin: 0; font-variant-numeric: tabular-nums; text-align: right; }
  .tiles dd.hot { color: #b7791f; font-weight: 600; }
</style>
