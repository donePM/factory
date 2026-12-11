<script lang="ts">
import { Button } from '@ui-sdk/svelte/button';
import { Checkbox, CheckboxIndicator } from '@ui-sdk/svelte/checkbox';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/svelte/collapsible';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/svelte/field';
import { Input } from '@ui-sdk/svelte/input';
import { Radio, RadioGroup, RadioIndicator } from '@ui-sdk/svelte/radio';
import { Textarea } from '@ui-sdk/svelte/textarea';
import { tick } from 'svelte';
import Crumbs from '#lib/Crumbs.svelte';
import { ago, i18n, type Key, t } from '#lib/i18n.svelte.ts';
import { saved } from '#lib/saved.ts';
import { enhance } from '$app/forms';

let { data, form } = $props();
const p = $derived(data.project);
const submitToggle = async (id: string) => {
  await tick();
  (document.getElementById(`toggle-${id}`) as HTMLFormElement | null)?.requestSubmit();
};
const json = (v: unknown) => JSON.stringify(v ?? {}, null, 2);
const repo = $derived(p.repo_url.replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, ''));

type Rules = { required_labels?: string[]; excluded_labels?: string[]; allowed_assignees?: string[] };
type Config = { repo?: string; project_key?: string; jql?: string };
const DEFAULT_RULES: Rules = { excluded_labels: ['wontfix', 'human-only', 'blocked'] };
const pr = $derived(data.policy.pr_and_integration);
const budgets = $derived(data.policy.budgets);
const tracker = $derived(data.policy.tracker);
const num = (n: number) => n.toLocaleString(i18n.lang === 'de' ? 'de-DE' : 'en-GB');

let type = $state('github_issues');
const summary = (r: Rules) =>
  [
    r.required_labels?.length ? t('proj.only', { labels: r.required_labels.join(', ') }) : '',
    r.excluded_labels?.length ? t('proj.skips', { labels: r.excluded_labels.join(', ') }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
</script>

{#snippet fields(kind: string, c: Config, r: Rules)}
  {#if kind === 'jira'}
    <Field class="narrow">
      <FieldLabel>{t('proj.jiraKey')}</FieldLabel>
      <Input name="project_key" required placeholder="FOLIO" defaultValue={c.project_key ?? ''} autocapitalize="characters" />
      <FieldDescription>{t('proj.jiraKeyHint')}</FieldDescription>
    </Field>
  {:else}
    <p class="done">
      <span aria-hidden="true">✓</span>
      <span><strong>{t('proj.nothing')}</strong><br />{t('proj.nothingHint', { repo: c.repo ?? repo })}</span>
    </p>
  {/if}
  <Collapsible>
    <CollapsibleTrigger>{t('proj.advanced')}</CollapsibleTrigger>
    <CollapsiblePanel>
      <div class="grid">
        {#if kind === 'jira'}
          <Field><FieldLabel>{t('proj.jql')}</FieldLabel><Input name="jql" placeholder={'status = "To Do"'} defaultValue={c.jql ?? ''} /></Field>
        {:else}
          <Field>
            <FieldLabel>{t('proj.repoOther')}</FieldLabel>
            <Input name="repo" placeholder={repo} defaultValue={c.repo ?? ''} />
            <FieldDescription>{t('proj.repoOtherHint')}</FieldDescription>
          </Field>
        {/if}
        <Field>
          <FieldLabel>{t('proj.required')}</FieldLabel>
          <Input name="required_labels" placeholder="factory" defaultValue={r.required_labels?.join(', ') ?? ''} />
          <FieldDescription>{t('proj.requiredHint')}</FieldDescription>
        </Field>
        <Field><FieldLabel>{t('proj.excluded')}</FieldLabel><Input name="excluded_labels" defaultValue={r.excluded_labels?.join(', ') ?? ''} /></Field>
        <Field>
          <FieldLabel>{t('proj.assignees')}</FieldLabel>
          <Input name="allowed_assignees" defaultValue={r.allowed_assignees?.join(', ') ?? ''} />
          <FieldDescription>{t('proj.assigneesHint')}</FieldDescription>
        </Field>
      </div>
    </CollapsiblePanel>
  </Collapsible>
{/snippet}

<Crumbs trail={[{ label: p.name, href: `/?project=${p.slug}` }, { label: t('proj.settings') }]} />

<div class="head">
  <div>
    <h1>{p.name}</h1>
    <p class="muted">{t('proj.repo', { repo, branch: p.default_branch })}</p>
  </div>
  <a class="btn" href="/?project={p.slug}">{t('proj.tasks')}</a>
</div>

{#if !p.is_active}<p class="hidden-note">{t('proj.hiddenNote')}</p>{/if}
{#if form?.error}<p role="alert" class="error">{form.error}</p>{/if}

<section class="card">
  <h2>{t('proj.sources')}</h2>
  <p class="muted">{t('proj.sourcesHint')}</p>
  {#each data.sources as s (s.id)}
    {@const r = s.ownership_rules_json as Rules}
    <div class="source">
      <form method="POST" action="?/toggleSource" use:enhance={saved(() => t('toast.saved'), false)} class="row" id="toggle-{s.id}">
        <input type="hidden" name="id" value={s.id} />
        <div class="grow">
          <strong>{t(`src.${s.source_type}` as Key)}</strong>
          <small>
            {s.last_synced_at ? t('proj.synced', { ago: ago(s.last_synced_at) }) : t('proj.never')}{#if summary(r)} · {summary(r)}{/if}
          </small>
        </div>
        <!-- saves on toggle; tick lets the checkbox update its hidden input first -->
        <label class="check"><Checkbox name="enabled" defaultChecked={s.is_enabled} onCheckedChange={() => submitToggle(s.id)}><CheckboxIndicator /></Checkbox> {t('proj.active')}</label>
      </form>
      <form method="POST" action="?/source" use:enhance={saved(() => t('toast.saved'), false)}>
        <input type="hidden" name="id" value={s.id} />
        <Collapsible>
          <CollapsibleTrigger>{t('proj.edit')}</CollapsibleTrigger>
          <CollapsiblePanel>
            <div class="stack">
              {@render fields(s.source_type, s.config_json as Config, r)}
              <div><Button type="submit">{t('proj.save')}</Button></div>
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </form>
    </div>
  {:else}
    <p class="empty">{t('proj.noSources')}</p>
  {/each}
</section>

<section class="card">
  <h2>{t('proj.add')}</h2>
  <p class="muted">{t('proj.addHint')}</p>
  <form method="POST" action="?/addSource" use:enhance={saved(() => t('toast.added'))} class="stack">
    <RadioGroup name="type" class="types" aria-label={t('proj.add')} bind:value={type}>
      {#each data.sourceTypes as k (k)}
        <label class="type" class:on={type === k}>
          <Radio value={k}><RadioIndicator /></Radio>
          <span><strong>{t(`src.${k}` as Key)}</strong><small>{t(`src.${k}.hint` as Key)}</small></span>
        </label>
      {/each}
    </RadioGroup>
    <div class="panel stack">
      {#key type}{@render fields(type, {}, DEFAULT_RULES)}{/key}
    </div>
    <div><Button type="submit" data-variant="solid">{t('proj.addGo', { name: t(`src.${type}` as Key) })}</Button></div>
  </form>
</section>

<section class="card">
  <h2>{t('proj.rules')}</h2>
  <p class="muted">{t('proj.rulesHint')}</p>
  <p>{t('proj.usage', { tokens: num(data.usage.tokens), cost: data.usage.cost.toFixed(2) })}
    {budgets.max_tokens_per_package ? t('proj.budget', { n: num(budgets.max_tokens_per_package) }) : t('proj.noBudget')}</p>
  <form method="POST" action="?/project" use:enhance={saved(() => t('toast.saved'), false)} class="stack">
    <div class="grid">
      <Field><FieldLabel>{t('proj.maxPrs')}</FieldLabel><Input name="max_open_factory_prs" type="number" min="1" defaultValue={String(pr.max_open_factory_prs)} /></Field>
      <Field><FieldLabel>{t('proj.attempts')}</FieldLabel><Input name="max_implement_attempts" type="number" min="1" defaultValue={String(budgets.max_implement_attempts)} /></Field>
      <Field><FieldLabel>{t('proj.securityRejections')}</FieldLabel><Input name="max_security_rejections" type="number" min="1" defaultValue={String(budgets.max_security_rejections)} /></Field>
      <Field><FieldLabel>{t('proj.reviewRejections')}</FieldLabel><Input name="max_review_rejections" type="number" min="1" defaultValue={String(budgets.max_review_rejections)} /></Field>
      <Field><FieldLabel>{t('proj.assignee')}</FieldLabel><Input name="assignee" placeholder="octocat" defaultValue={tracker.assignee} /></Field>
    </div>
    <p class="muted">{t('proj.trackerHint', { label: tracker.in_progress_label })}</p>
    <label class="check"><Checkbox name="auto_merge" defaultChecked={pr.auto_merge.enabled}><CheckboxIndicator /></Checkbox> {t('proj.autoMerge')}</label>
    <label class="check"><Checkbox name="close_done" defaultChecked={tracker.on_done === 'close'}><CheckboxIndicator /></Checkbox> {t('proj.closeDone')}</label>
    <Collapsible>
      <CollapsibleTrigger>{t('proj.dev')}</CollapsibleTrigger>
      <CollapsiblePanel>
        <p class="muted small">{t('proj.devHint')}</p>
        <div class="grid code">
          <Field><FieldLabel>commands_json</FieldLabel><Textarea name="commands" rows={12} defaultValue={json(data.commands)} /></Field>
          <Field><FieldLabel>policy_json</FieldLabel><Textarea name="policy" rows={12} defaultValue={json(data.policy)} /></Field>
        </div>
      </CollapsiblePanel>
    </Collapsible>
    <div><Button type="submit">{t('proj.save')}</Button></div>
  </form>
</section>

<section class="card">
  <h2>{t('proj.manage')}</h2>
  <div class="manage">
    <form method="POST" action="?/visibility" use:enhance={saved(() => t(p.is_active ? 'toast.hidden' : 'toast.shown'), false)}>
      <input type="hidden" name="active" value={String(!p.is_active)} />
      <strong>{t(p.is_active ? 'proj.hide' : 'proj.show')}</strong>
      <p class="muted small">{t(p.is_active ? 'proj.hideHint' : 'proj.showHint')}</p>
      <Button type="submit">{t(p.is_active ? 'proj.hide' : 'proj.show')}</Button>
    </form>
    <form method="POST" action="?/delete" use:enhance={saved(() => t('toast.deleted'))} class="danger">
      <strong>{t('proj.delete')}</strong>
      <p class="muted small">{t('proj.deleteHint')}</p>
      <Field>
        <FieldLabel>{t('proj.deleteConfirm', { slug: p.slug })}</FieldLabel>
        <Input name="confirm" required autocomplete="off" />
      </Field>
      <div><Button type="submit">{t('proj.deleteGo')}</Button></div>
    </form>
  </div>
</section>

<style>
  .head { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; margin-bottom: 1.25rem; }
  .head > div { flex: 1 1 18rem; }
  h1 { margin: 0; }
  .head p { margin: 0.1rem 0 0; }
  .btn { display: inline-flex; align-items: center; height: 2.5rem; padding: 0 1rem; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: var(--text); text-decoration: none; font-weight: 500; }
  .btn:hover { border-color: var(--blue); color: var(--text); }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 14px; padding: 1.4rem 1.5rem; margin-bottom: 1.25rem; max-width: 60rem; }
  .card h2 { margin: 0 0 0.2rem; font-size: 1.1rem; }
  .card > .muted { margin: 0 0 1rem; }
  .muted { color: var(--muted); }
  .small { font-size: 0.85rem; }
  .error { color: var(--red); }
  .hidden-note { max-width: 60rem; padding: 0.8rem 1rem; border: 1px solid var(--amber-line); border-radius: 12px; background: var(--amber-bg); }
  .manage { display: grid; grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr)); gap: 0.9rem; margin-top: 0.8rem; }
  .manage form { display: flex; flex-direction: column; gap: 0.6rem; align-items: flex-start; padding: 1rem; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); }
  .manage p { margin: 0; }
  .manage :global([data-slot='field']) { width: 100%; }
  .danger { border-color: color-mix(in srgb, var(--red) 45%, var(--line)) !important; }
  .danger :global([data-slot='button']) { border-color: var(--red); color: var(--red); }
  .empty { color: var(--muted); padding: 1rem; border: 1px dashed var(--line); border-radius: 12px; margin: 0; }
  .stack { display: flex; flex-direction: column; gap: 0.9rem; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: 0.9rem; padding-top: 0.6rem; }
  .code :global(textarea) { font: 0.8rem ui-monospace, monospace; }
  .source { padding: 0.9rem 1rem; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); margin-bottom: 0.6rem; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 1rem; }
  .grow { flex: 1 1 14rem; display: flex; flex-direction: column; }
  .grow small, .type small { color: var(--muted); font-size: 0.85rem; }
  .check { display: inline-flex; align-items: center; gap: 0.5rem; }
  .card :global(.types) { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 0.75rem; }
  .type { display: flex; gap: 0.6rem; align-items: flex-start; padding: 1rem; border: 2px solid var(--line); border-radius: 12px; background: var(--panel); cursor: pointer; }
  .type > span { display: flex; flex-direction: column; gap: 0.25rem; }
  .type.on { border-color: var(--blue); background: var(--blue-tint); }
  .panel { padding: 1.1rem; border: 1px solid var(--line2); border-radius: 12px; background: var(--panel); }
  .panel :global(.narrow) { max-width: 22rem; }
  .done { display: flex; gap: 0.75rem; margin: 0; color: var(--muted); }
  .done > span:first-child { flex: none; width: 1.5rem; height: 1.5rem; border-radius: 50%; display: grid; place-items: center; background: var(--green-bg); color: var(--green); font-weight: 700; }
  .done strong { color: var(--text); }
</style>
