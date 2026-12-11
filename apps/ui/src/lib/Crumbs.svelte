<script lang="ts">
import { t } from '#lib/i18n.svelte.ts';
import { back } from '#lib/nav.svelte.ts';

// The same back bar on every subpage: the control room keeps its filters, then where you are.
let { trail = [] }: { trail?: { label: string; href?: string }[] } = $props();
</script>

<nav class="crumbs" aria-label="Breadcrumb">
  <a class="back" href={back.home}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
    {t('nav.home')}
  </a>
  {#each trail as c, i (i)}
    <span aria-hidden="true">/</span>
    {#if c.href}<a href={c.href}>{c.label}</a>{:else}<span aria-current={i === trail.length - 1 ? 'page' : undefined}>{c.label}</span>{/if}
  {/each}
</nav>

<style>
  .crumbs { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; margin-bottom: 1.25rem; color: var(--faint); font-size: 0.9rem; }
  .crumbs a { color: var(--muted); text-decoration: none; }
  .crumbs a:hover { color: var(--text); }
  .crumbs [aria-current] { color: var(--text); }
  .back { display: inline-flex; align-items: center; gap: 0.5rem; height: 2.25rem; padding: 0 0.9rem 0 0.6rem; border: 1px solid var(--line); border-radius: 99rem; background: var(--surface); color: var(--text) !important; font-weight: 500; }
  .back:hover { border-color: var(--blue); }
</style>
