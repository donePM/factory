<script lang="ts">
import { Button } from '@ui-sdk/svelte/button';
import Crumbs from '#lib/Crumbs.svelte';
import { ago, t } from '#lib/i18n.svelte.ts';
import { saved } from '#lib/saved.ts';
import { enhance } from '$app/forms';

let { data } = $props();
</script>

<Crumbs trail={[{ label: t('archive.title') }]} />
<h1>{t('archive.title')}</h1>
<p class="muted">{t('archive.hint')}</p>

{#if data.projects.length}
  <table>
    <thead><tr><th>{t('archive.project')}</th><th>{t('archive.repo')}</th><th>{t('archive.since')}</th><th></th></tr></thead>
    <tbody>
      {#each data.projects as p (p.slug)}
        <tr>
          <td><a href="/projects/{p.slug}">{p.name}</a></td>
          <td class="muted">{p.repo_url.replace(/^https:\/\/github\.com\//, '')}</td>
          <td class="muted">{ago(p.since)}</td>
          <td>
            <!-- The project page's action; reactivating keeps the visitor here. -->
            <form method="POST" action="/projects/{p.slug}?/visibility" use:enhance={saved(() => t('toast.shown'))}>
              <input type="hidden" name="active" value="true" />
              <Button type="submit">{t('proj.show')}</Button>
            </form>
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
{:else}
  <p class="empty">{t('archive.empty')}</p>
{/if}

<style>
  table { width: 100%; max-width: 60rem; border-collapse: collapse; }
  th { text-align: left; font-weight: 600; color: var(--muted); padding: 0.5rem 0.8rem; border-bottom: 1px solid var(--line); }
  td { padding: 0.7rem 0.8rem; border-bottom: 1px solid var(--line); }
  td:last-child { text-align: right; }
</style>
