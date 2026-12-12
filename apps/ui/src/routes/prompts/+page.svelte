<script lang="ts">
import Crumbs from '#lib/Crumbs.svelte';
import { type Key, t } from '#lib/i18n.svelte.ts';

let { data } = $props();
</script>

<Crumbs trail={[{ label: t('nav.prompts') }]} />
<h1>{t('prompts.title')}</h1>
<p class="intro">{t('prompts.intro')}</p>

<nav aria-label={t('prompts.title')} class="jump">
  {#each data.prompts as p (p.agent)}<a href="#{p.agent}">{t(`prompts.agent.${p.agent}` as Key)}</a>{/each}
</nav>

{#each data.prompts as p (p.agent)}
  <section class="card" id={p.agent}>
    <h2>{t(`prompts.agent.${p.agent}` as Key)}</h2>
    <p class="role">{t(`prompts.role.${p.agent}` as Key)}</p>
    <!-- Placeholders (odd parts) stand for what each package fills in. -->
    <pre>{#each p.prompt.split(/(‹[^›]*›)/) as part, i}{#if i % 2}<mark>{part}</mark>{:else}{part}{/if}{/each}</pre>
  </section>
{/each}

<style>
  .intro { color: var(--muted); max-width: 70ch; }
  .jump { display: flex; flex-wrap: wrap; gap: 0.4rem 1rem; margin: 1rem 0 1.2rem; }
  .card { background: var(--surface); border: 1px solid var(--line2); border-radius: 14px; padding: 1rem 1.1rem; margin-bottom: 1rem; scroll-margin-top: 1rem; }
  .card h2 { margin: 0 0 0.2rem; font-size: 1.15rem; }
  .role { color: var(--muted); margin: 0 0 0.8rem; }
  pre { max-height: none; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 0.9rem 1rem; margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text); }
  mark { background: var(--blue-tint); color: var(--blue-text); border-radius: 4px; padding: 0 0.15em; }
</style>
