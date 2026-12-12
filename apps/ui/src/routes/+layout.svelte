<script lang="ts">
import '../app.css';
import '@ui-sdk/core/web.css';
import { Button } from '@ui-sdk/svelte/button';
import { OverlayHost } from '@ui-sdk/svelte/overlays';
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from '@ui-sdk/svelte/segmented-control';
import { onMount } from 'svelte';
import { i18n, type Lang, t } from '#lib/i18n.svelte.ts';
import { back } from '#lib/nav.svelte.ts';
import { page } from '$app/state';

let { children, data } = $props();

onMount(() => i18n.load());
const langs: { key: Lang; label: string }[] = [
  { key: 'en', label: 'EN' },
  { key: 'de', label: 'DE' },
];
</script>

<svelte:head>
  <title>donePM factory</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
</svelte:head>

<header>
  <a class="brand" href="/"><img src="/favicon.svg" alt="" width="26" height="26" /> donePM <span>Factory</span></a>
  <nav aria-label="Main">
    <a href={back.home} aria-current={page.url.pathname === '/' ? 'page' : undefined}>{t('nav.home')}</a>
    <a href="/suggestions" aria-current={page.url.pathname.startsWith('/suggestions') ? 'page' : undefined}>{t('nav.suggestions')}</a>
    <a href="/prompts" aria-current={page.url.pathname.startsWith('/prompts') ? 'page' : undefined}>{t('nav.prompts')}</a>
  </nav>
  {#if data.pause}
    <span class="live paused" title={t('nav.paused_by', { who: data.pause.paused_by })}>{t('nav.paused')}</span>
  {:else}
    <span class="live"><span class="pulse" aria-hidden="true"></span>{t('nav.live')}</span>
  {/if}
  <form method="POST" action="/pause">
    <input type="hidden" name="pause" value={data.pause ? '0' : '1'} />
    <input type="hidden" name="back" value={page.url.pathname + page.url.search} />
    <Button type="submit" aria-label={t(data.pause ? 'nav.resume' : 'nav.pause')} title={t(data.pause ? 'nav.resume' : 'nav.pause')}>
      <span aria-hidden="true">{data.pause ? '▶' : '❚❚'}</span>
    </Button>
  </form>
  <SegmentedControl aria-label={t('nav.lang')} value={i18n.lang} onValueChange={(v) => v && i18n.set(v as Lang)}>
    <SegmentedControlIndicator />
    {#each langs as l (l.key)}<SegmentedControlItem value={l.key}>{l.label}</SegmentedControlItem>{/each}
  </SegmentedControl>
  {#if data.user}
    <form method="POST" action="/auth/logout">
      <span>{data.user}</span>
      <Button type="submit">{t('nav.logout')}</Button>
    </form>
  {/if}
</header>
<main>{@render children()}</main>
<OverlayHost />

<style>
  :global(:root) {
    color-scheme: dark;
    --bg: #0e1116; --surface: #161b22; --panel: #12161c; --line: #2a313c; --line2: #232a34;
    --text: #e6edf3; --muted: #9aa4b2; --faint: #5b6472;
    --blue: #4c8dff; --blue-text: #8ab4ff; --blue-tint: #13213a;
    --amber: #f0a44b; --amber-bg: #2a1f10; --amber-line: #6b4a1e; --amber-text: #e5c9a0;
    --green: #3fb97a; --green-bg: #11241a; --green-line: #2d6b48; --green-text: #9fd9b8;
    --red: #f28b82;
    --ui-background: var(--bg); --ui-foreground: var(--text); --ui-primary: var(--blue);
    --ui-border: var(--line); --ui-muted-foreground: var(--muted); --ui-muted: var(--panel); --ui-input: var(--line);
  }
  :global(body) { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.5 Inter, system-ui, sans-serif; }
  :global(h1), :global(h2), :global(h3) { font-family: 'Space Grotesk', Inter, system-ui, sans-serif; letter-spacing: -0.01em; }
  :global(a) { color: var(--blue-text); }
  :global(a:hover) { color: #b5ceff; }
  :global(input), :global(textarea), :global(select) { background: var(--panel); color: var(--text); border: 1px solid var(--line); border-radius: 8px; padding: 0.45rem 0.6rem; font: inherit; }
  :global(.pulse) { display: inline-block; width: 0.6rem; height: 0.6rem; border-radius: 50%; background: var(--blue); animation: pulse 1.6s ease-out infinite; flex: none; }
  @keyframes -global-pulse { 0% { box-shadow: 0 0 0 0 rgba(76, 141, 255, 0.6); } 100% { box-shadow: 0 0 0 10px rgba(76, 141, 255, 0); } }
  @media (prefers-reduced-motion: reduce) { :global(.pulse) { animation: none; } }
  :global(.state) { font: 0.75rem ui-monospace, monospace; padding: 0.1rem 0.4rem; border-radius: 0.25rem; background: #2a313c; color: var(--text); }
  :global(.state.ESCALATED), :global(.state.FAILED) { background: #5a1d1d; }
  :global(.state.AWAITING_HUMAN_APPROVAL) { background: var(--amber-line); }
  :global(.state.COMPLETED) { background: var(--green-line); }
  :global(table) { border-collapse: collapse; width: 100%; }
  :global(th), :global(td) { text-align: left; padding: 0.4rem 0.6rem; border-bottom: 1px solid var(--line2); vertical-align: top; }
  :global(pre) { background: var(--panel); border: 1px solid var(--line2); border-radius: 8px; padding: 0.75rem; overflow: auto; max-height: 24rem; font-size: 0.8rem; }

  header { display: flex; align-items: center; gap: 2rem; padding: 0.9rem 2rem; border-bottom: 1px solid var(--line2); background: var(--panel); }
  .brand { display: flex; align-items: center; gap: 0.6rem; color: var(--text); text-decoration: none; font: 700 1.05rem 'Space Grotesk', Inter, sans-serif; }
  .brand span { color: var(--muted); font-weight: 500; }
  nav { display: flex; gap: 0.3rem; }
  nav a { color: var(--muted); text-decoration: none; padding: 0.35rem 0.8rem; border-radius: 8px; }
  nav a:hover { color: var(--text); }
  nav a[aria-current='page'] { color: var(--text); background: var(--surface); }
  .live.paused { color: var(--amber); }
  .live { margin-left: auto; display: flex; align-items: center; gap: 0.5rem; color: var(--muted); font-size: 0.85rem; }
  header form { display: flex; gap: 0.6rem; align-items: center; color: var(--muted); font-size: 0.85rem; }
  main { padding: 2rem; max-width: 84rem; margin: 0 auto; }
</style>
