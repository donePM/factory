<script lang="ts">
import Crumbs from '#lib/Crumbs.svelte';
import { t } from '#lib/i18n.svelte.ts';
import type { PageData } from './$types';

let { data }: { data: PageData } = $props();
const name = $derived(data.path.split('/').at(-1) ?? data.path);
// A tool call is shown with its output, which follows it in the log.
const outputOf = (i: number) => (data.steps[i + 1]?.kind === 'output' ? data.steps[i + 1] : null);
</script>

<Crumbs trail={[...(data.pkg ? [{ label: t('log.package'), href: `/packages/${data.pkg}` }] : []), { label: name }]} />

<h1>{name}</h1>
<p class="small"><a href="/artifacts/{data.path}">{t('log.raw')}</a></p>

{#if data.text !== null}
  <pre>{data.text}</pre>
{:else}
  <ol class="steps">
    {#each data.steps as s, i (i)}
      {#if s.kind === 'say'}
        <li class="say">{s.text}</li>
      {:else if s.kind === 'think'}
        <li class="think">{s.text}</li>
      {:else if s.kind === 'call'}
        {@const o = outputOf(i)}
        <li class="call" class:error={o?.error}>
          <details>
            <summary><code>{s.text.split('\n')[0]}</code></summary>
            {#if s.text.includes('\n')}<pre>{s.text}</pre>{/if}
            {#if o}<pre class="out">{o.text || '∅'}</pre>{/if}
          </details>
        </li>
      {:else if s.kind === 'output' && data.steps[i - 1]?.kind !== 'call'}
        <li class="call"><pre class="out">{s.text}</pre></li>
      {:else if s.kind === 'end'}
        <li class="end" class:error={s.error}>{s.text}</li>
      {/if}
    {/each}
  </ol>
{/if}

<style>
  .steps { list-style: none; padding: 0; display: grid; gap: 0.5rem; }
  .say { white-space: pre-wrap; }
  .think { white-space: pre-wrap; color: var(--muted, #888); font-style: italic; }
  .call summary { cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .call.error summary code { color: #d33; }
  .end { white-space: pre-wrap; border-top: 1px solid var(--line2); padding-top: 0.5rem; }
  .end.error { color: #d33; }
  pre { font-size: 0.78rem; max-height: 24rem; overflow: auto; white-space: pre-wrap; }
</style>
