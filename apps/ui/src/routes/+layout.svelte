<script lang="ts">
import '@ui-sdk/core/web.css';
import { OverlayHost } from '@ui-sdk/svelte/overlays';

let { children, data } = $props();
</script>

<svelte:head><title>donePM factory</title></svelte:head>

<header>
  <nav><a href="/">donePM factory</a> <a href="/suggestions">Vorschläge</a></nav>
  {#if data.user}
    <form method="POST" action="/auth/logout">
      <span>{data.user}</span>
      <button type="submit">Abmelden</button>
    </form>
  {/if}
</header>
<main>{@render children()}</main>
<OverlayHost />

<style>
  :global(body) { font-family: system-ui, sans-serif; margin: 0; }
  header { padding: 0.75rem 1.5rem; border-bottom: 1px solid #8884; font-weight: 600; display: flex; justify-content: space-between; align-items: center; }
  header form { display: flex; gap: 0.75rem; align-items: center; font-weight: 400; }
  header a { color: inherit; text-decoration: none; }
  nav { display: flex; gap: 1.5rem; }
  nav a + a { font-weight: 400; }
  main { padding: 1.5rem; max-width: 80rem; }
  :global(.state) { font: 0.75rem ui-monospace, monospace; padding: 0.1rem 0.4rem; border-radius: 0.25rem; background: #444; color: #fff; }
  :global(.state.ESCALATED), :global(.state.FAILED) { background: #8b1e1e; }
  :global(.state.AWAITING_HUMAN_APPROVAL) { background: #7a5d00; }
  :global(.state.COMPLETED) { background: #1e6b2e; }
  :global(table) { border-collapse: collapse; width: 100%; }
  :global(th), :global(td) { text-align: left; padding: 0.4rem 0.6rem; border-bottom: 1px solid #8884; vertical-align: top; }
  :global(pre) { background: #8882; padding: 0.75rem; overflow: auto; max-height: 24rem; font-size: 0.8rem; }
</style>
