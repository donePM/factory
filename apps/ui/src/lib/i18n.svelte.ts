import type { AgentStep } from '@factory/app/api';

const en = {
  'nav.home': 'Control room',
  'nav.suggestions': 'Suggestions',
  'nav.logout': 'Sign out',
  'nav.live': 'Live · updated every 3 seconds',
  'nav.lang': 'Language',

  'home.needs.0': 'All good. Nothing needs you right now.',
  'home.needs.1': 'One task needs you.',
  'home.needs.n': '{n} tasks need you.',
  'home.intro':
    'The AI works through tasks on its own, from top to bottom. You are only needed when it gets stuck or something must be approved.',
  'kpi.running': 'being worked on',
  'kpi.waiting': 'waiting for your decision',
  'kpi.queue': 'in the queue',
  'kpi.week': 'finished this week',
  'home.allProjects': 'All projects',
  'home.settings': 'Project settings',
  'view.flow': 'Process',
  'view.track': 'Per task',
  'flow.title': 'The process',
  'flow.click': 'Click a step to see its tasks',
  'flow.rework': 'Rework',
  'flow.reworkHint': 'Test or review not passed',
  'flow.stuck': 'stuck',
  'flow.continue': 'continue',
  'flow.cancel': 'cancel',
  'flow.risk': 'if risky',
  'flow.approved': 'approved',
  'flow.running': 'running now',
  'rev.code': 'Code & architecture',
  'rev.codeHint': 'checks every change',
  'rev.ux': 'Usability',
  'rev.uxHint': 'only for user interfaces',

  'stage.ready': 'Ready',
  'stage.ready.hint': 'waits for a free AI',
  'stage.plan': 'Plan',
  'stage.plan.hint': 'AI reads and plans',
  'stage.build': 'Build',
  'stage.build.hint': 'AI writes code & tests',
  'stage.check': 'Test',
  'stage.check.hint': 'build & tests run',
  'stage.security': 'Security',
  'stage.security.hint': 'a second AI looks for holes',
  'stage.review': 'Review',
  'stage.review.hint': 'AI reviewers check the work',
  'stage.integrate': 'Merge',
  'stage.integrate.hint': 'goes into the project',
  'stage.done': 'Done',
  'stage.done.hint': 'is in the project',
  'stage.approve': 'Approval',
  'stage.approve.hint': 'a person approves',
  'stage.escalated': 'Needs help',
  'stage.escalated.hint': 'can happen at any step',
  'stage.stopped': 'Cancelled',
  'stage.stopped.hint': 'failed or stopped on purpose',

  'needs.title': "You're needed",
  'needs.none': 'Nothing to decide. The AI is working on its own.',
  'needs.stuck': 'stuck {since}',
  'needs.waiting': 'waiting {since}',
  'needs.decide': 'Review and decide',
  'needs.approve':
    'The change is ready. Because it carries some risk, a person must approve it before it goes into the project.',
  'active.title': 'Active now',
  'active.none': 'The AI is idle right now.',
  'active.step': 'Step {i} of {n}: {label}',
  'active.round': 'round {n}',
  'active.doing': 'What the AI is doing',
  'active.log': 'View the full log',
  'next.title': 'Up next',
  'next.none': 'The queue is empty.',
  'next.waitsFor': 'waits for {title}',
  'next.ready': 'ready',
  'done.title': 'Recently done',
  'list.inProgress': 'In progress',
  'list.showAll': 'show all',
  'list.empty': 'Nothing here right now.',
  'list.running': 'running',
  'list.waiting': 'waiting',
  'list.ended': 'ended',
  'track.task': 'Task',
  'track.state': 'Status',
  'track.legend': 'filled: done · blue: the task is here now · empty: still to come',

  'time.now': 'just now',
  'time.min': '{n} min ago',
  'time.h': '{n} h ago',
  'time.d': '{n} days ago',

  'reason.BUDGET_EXHAUSTED':
    'The AI tried {n} times and still could not finish. It stopped so it does not burn more budget.',
  'reason.PACKAGE_TIMEOUT': 'The task took too long and was stopped.',
  'reason.CONFIG_INVALID': 'The project settings are invalid, so the AI cannot work on it.',
  'reason.REBASE_CONFLICT': 'The change clashes with newer changes in the project.',
  'reason.POST_REBASE_CHECK_FAILED': 'After catching up with the project, the tests no longer pass.',
  'reason.FIX_NOT_FOUND': 'No manual fix was found on the branch.',
  'reason.other': 'The AI got stuck and needs a decision.',
  'reason.last': 'Last problem: {text}',
  'reason.findings': '{who} is not satisfied yet: {n} points are open.',

  'step.note': 'notes: {w}',
  'step.read': 'reads {w}',
  'step.search': 'searches for “{w}”',
  'step.edit': 'changes {w}',
  'step.write': 'writes {w}',
  'step.run': 'runs: {w}',
  'step.todo': 'updates its to-do list',
  'step.tool': 'uses {w}',
  'step.done': 'is finished',
  'step.error': 'stopped with an error',

  'pkg.back': 'Control room',
  'pkg.decide': 'Needs your decision',
  'pkg.what': 'What happened?',
  'pkg.todo': 'What do you want to do?',
  'pkg.retry': 'Keep trying',
  'pkg.retry.hint': 'The AI continues where it stopped, with a fresh budget.',
  'pkg.recommended': 'Recommended',
  'pkg.reset': 'Start over',
  'pkg.reset.hint': 'Throws away the current attempt and plans again from scratch.',
  'pkg.abort': 'Cancel the task',
  'pkg.abort.hint': 'The task is stopped for good.',
  'pkg.final': 'Final',
  'pkg.note': 'Hint for the AI (optional)',
  'pkg.notePlaceholder': 'e.g. “Only fix the open points, change nothing else.”',
  'pkg.dependents': 'Careful: {n} other task(s) wait for this one and will never start: {titles}',
  'pkg.confirm.retry': 'Keep trying',
  'pkg.confirm.reset': 'Start over',
  'pkg.confirm.abort': 'Cancel task for good',
  'pkg.ok.retry': 'Done. The AI continues working on this task.',
  'pkg.ok.reset': 'Done. The task starts over.',
  'pkg.ok.abort': 'Done. The task was cancelled.',
  'pkg.ok.approve': 'Approved. The change goes into the project.',
  'pkg.approveTitle': 'Approve this change?',
  'pkg.approve': 'Approve',
  'pkg.findings': 'The {n} open points',
  'pkg.journey': 'The path of this task',
  'pkg.round': 'Round {n}',
  'pkg.waitsForYou': 'Waits for you',
  'pkg.now': 'Now',
  'pkg.status.running': 'running now',
  'pkg.status.waiting': 'waiting',
  'pkg.status.ended': 'finished',
  'pkg.tech': 'Technical details',
  'pkg.workbench': 'Workbench',
  'pkg.diff': 'Changed files',
  'pkg.noWorktree': 'No worktree.',
  'pkg.reviews': 'Reviews',
  'pkg.transitions': 'All transitions',
  'pkg.log': 'Full log',
  'pkg.files': '{n} files',
  'pkg.lines': '{n} lines',
  'pkg.approvedBy': 'Approved by {who}',
  'pkg.advancedReset': 'Reset to a state',
  'pkg.rescope': 'Change the plan (rescope)',
  'pkg.rescopeGo': 'Start again with this plan',
  'pkg.split': 'Split into smaller tasks',
  'pkg.splitHelp': 'Separate blocks with ---. The first line is the title, optionally a line files: a, b.',
  'pkg.splitGo': 'Split and cancel this task',
  'pkg.manual': 'Fix it by hand',
  'pkg.manualHelp':
    'Push a fix to the branch, then take it over. The worker checks and integrates the pushed state.',
  'pkg.manualGo': 'Take over the fix',
} as const;

export type Key = keyof typeof en;

const de: Record<Key, string> = {
  'nav.home': 'Leitstand',
  'nav.suggestions': 'Vorschläge',
  'nav.logout': 'Abmelden',
  'nav.live': 'Live · aktualisiert alle 3 Sekunden',
  'nav.lang': 'Sprache',

  'home.needs.0': 'Alles gut. Gerade braucht dich nichts.',
  'home.needs.1': 'Eine Aufgabe braucht dich.',
  'home.needs.n': '{n} Aufgaben brauchen dich.',
  'home.intro':
    'Die KI arbeitet Aufgaben selbstständig von oben nach unten ab. Du wirst nur gebraucht, wenn sie feststeckt oder etwas freigegeben werden muss.',
  'kpi.running': 'wird gerade bearbeitet',
  'kpi.waiting': 'wartet auf deine Entscheidung',
  'kpi.queue': 'in der Warteschlange',
  'kpi.week': 'diese Woche fertig geworden',
  'home.allProjects': 'Alle Projekte',
  'home.settings': 'Projekt-Einstellungen',
  'view.flow': 'Ablauf',
  'view.track': 'Pro Aufgabe',
  'flow.title': 'Der Ablauf',
  'flow.click': 'Klick auf einen Schritt zeigt seine Aufgaben',
  'flow.rework': 'Nachbessern',
  'flow.reworkHint': 'Test oder Gutachten nicht bestanden',
  'flow.stuck': 'steckt fest',
  'flow.continue': 'weiter',
  'flow.cancel': 'abbrechen',
  'flow.risk': 'bei Risiko',
  'flow.approved': 'freigegeben',
  'flow.running': 'läuft gerade',
  'rev.code': 'Code & Architektur',
  'rev.codeHint': 'prüft jede Änderung',
  'rev.ux': 'Bedienung',
  'rev.uxHint': 'nur bei Oberflächen',

  'stage.ready': 'Bereit',
  'stage.ready.hint': 'wartet auf eine freie KI',
  'stage.plan': 'Planen',
  'stage.plan.hint': 'KI liest und plant',
  'stage.build': 'Umsetzen',
  'stage.build.hint': 'KI schreibt Code & Tests',
  'stage.check': 'Testen',
  'stage.check.hint': 'Build & Tests laufen',
  'stage.security': 'Sicherheit',
  'stage.security.hint': 'zweite KI sucht Lücken',
  'stage.review': 'Begutachten',
  'stage.review.hint': 'KI-Gutachter prüfen',
  'stage.integrate': 'Zusammenführen',
  'stage.integrate.hint': 'wird ins Projekt übernommen',
  'stage.done': 'Fertig',
  'stage.done.hint': 'steckt im Projekt',
  'stage.approve': 'Freigabe',
  'stage.approve.hint': 'ein Mensch gibt frei',
  'stage.escalated': 'Braucht Hilfe',
  'stage.escalated.hint': 'kann bei jedem Schritt passieren',
  'stage.stopped': 'Abgebrochen',
  'stage.stopped.hint': 'gescheitert oder bewusst gestoppt',

  'needs.title': 'Du bist gefragt',
  'needs.none': 'Nichts zu entscheiden. Die KI arbeitet selbstständig.',
  'needs.stuck': 'steckt fest, {since}',
  'needs.waiting': 'wartet, {since}',
  'needs.decide': 'Ansehen und entscheiden',
  'needs.approve':
    'Die Änderung ist fertig. Weil sie ein Risiko birgt, muss ein Mensch sie freigeben, bevor sie ins Projekt geht.',
  'active.title': 'Gerade aktiv',
  'active.none': 'Die KI hat gerade nichts zu tun.',
  'active.step': 'Schritt {i} von {n}: {label}',
  'active.round': 'Runde {n}',
  'active.doing': 'Was die KI gerade tut',
  'active.log': 'Ganzes Protokoll ansehen',
  'next.title': 'Als Nächstes',
  'next.none': 'Die Warteschlange ist leer.',
  'next.waitsFor': 'wartet auf {title}',
  'next.ready': 'bereit',
  'done.title': 'Zuletzt fertig',
  'list.inProgress': 'In Arbeit',
  'list.showAll': 'alle zeigen',
  'list.empty': 'Hier ist gerade nichts.',
  'list.running': 'läuft',
  'list.waiting': 'wartet',
  'list.ended': 'beendet',
  'track.task': 'Aufgabe',
  'track.state': 'Stand',
  'track.legend': 'gefüllt: erledigt · blau: hier ist die Aufgabe gerade · leer: kommt noch',

  'time.now': 'gerade eben',
  'time.min': 'vor {n} Min.',
  'time.h': 'vor {n} Std.',
  'time.d': 'vor {n} Tagen',

  'reason.BUDGET_EXHAUSTED':
    'Die KI hat es {n}-mal versucht und ist nicht fertig geworden. Sie hat angehalten, damit kein weiteres Budget verbraucht wird.',
  'reason.PACKAGE_TIMEOUT': 'Die Aufgabe hat zu lange gedauert und wurde gestoppt.',
  'reason.CONFIG_INVALID': 'Die Projekt-Einstellungen sind ungültig, die KI kann nicht arbeiten.',
  'reason.REBASE_CONFLICT': 'Die Änderung kollidiert mit neueren Änderungen im Projekt.',
  'reason.POST_REBASE_CHECK_FAILED': 'Nach dem Abgleich mit dem Projekt laufen die Tests nicht mehr.',
  'reason.FIX_NOT_FOUND': 'Auf dem Branch wurde kein manueller Fix gefunden.',
  'reason.other': 'Die KI steckt fest und braucht eine Entscheidung.',
  'reason.last': 'Letztes Problem: {text}',
  'reason.findings': '{who} ist noch nicht zufrieden: {n} Punkte sind offen.',

  'step.note': 'notiert: {w}',
  'step.read': 'liest {w}',
  'step.search': 'sucht nach „{w}“',
  'step.edit': 'ändert {w}',
  'step.write': 'schreibt {w}',
  'step.run': 'führt aus: {w}',
  'step.todo': 'aktualisiert die Aufgabenliste',
  'step.tool': 'nutzt {w}',
  'step.done': 'ist fertig',
  'step.error': 'ist mit einem Fehler gestoppt',

  'pkg.back': 'Leitstand',
  'pkg.decide': 'Braucht deine Entscheidung',
  'pkg.what': 'Was ist passiert?',
  'pkg.todo': 'Was möchtest du tun?',
  'pkg.retry': 'Weiter versuchen',
  'pkg.retry.hint': 'Die KI macht dort weiter, wo sie aufgehört hat, mit neuem Budget.',
  'pkg.recommended': 'Empfohlen',
  'pkg.reset': 'Von vorn beginnen',
  'pkg.reset.hint': 'Verwirft den aktuellen Versuch und plant neu.',
  'pkg.abort': 'Aufgabe abbrechen',
  'pkg.abort.hint': 'Die Aufgabe wird endgültig gestoppt.',
  'pkg.final': 'Endgültig',
  'pkg.note': 'Hinweis für die KI (optional)',
  'pkg.notePlaceholder': 'z. B. „Nur die offenen Punkte beheben, sonst nichts ändern.“',
  'pkg.dependents': 'Achtung: {n} andere Aufgabe(n) warten auf diese und starten dann nie: {titles}',
  'pkg.confirm.retry': 'Weiter versuchen',
  'pkg.confirm.reset': 'Von vorn beginnen',
  'pkg.confirm.abort': 'Aufgabe endgültig abbrechen',
  'pkg.ok.retry': 'Erledigt. Die KI arbeitet weiter an dieser Aufgabe.',
  'pkg.ok.reset': 'Erledigt. Die Aufgabe beginnt von vorn.',
  'pkg.ok.abort': 'Erledigt. Die Aufgabe wurde abgebrochen.',
  'pkg.ok.approve': 'Freigegeben. Die Änderung geht ins Projekt.',
  'pkg.approveTitle': 'Diese Änderung freigeben?',
  'pkg.approve': 'Freigeben',
  'pkg.findings': 'Die {n} offenen Punkte',
  'pkg.journey': 'Der Weg dieser Aufgabe',
  'pkg.round': 'Runde {n}',
  'pkg.waitsForYou': 'Wartet auf dich',
  'pkg.now': 'Jetzt',
  'pkg.status.running': 'läuft gerade',
  'pkg.status.waiting': 'wartet',
  'pkg.status.ended': 'abgeschlossen',
  'pkg.tech': 'Technische Details',
  'pkg.workbench': 'Werkbank',
  'pkg.diff': 'Geänderte Dateien',
  'pkg.noWorktree': 'Kein Worktree vorhanden.',
  'pkg.reviews': 'Gutachten',
  'pkg.transitions': 'Alle Übergänge',
  'pkg.log': 'Volles Log',
  'pkg.files': '{n} Dateien',
  'pkg.lines': '{n} Zeilen',
  'pkg.approvedBy': 'Freigegeben von {who}',
  'pkg.advancedReset': 'Auf einen Zustand zurücksetzen',
  'pkg.rescope': 'Plan ändern (Rescope)',
  'pkg.rescopeGo': 'Mit diesem Plan neu starten',
  'pkg.split': 'In kleinere Aufgaben aufteilen',
  'pkg.splitHelp': 'Blöcke mit --- trennen. Erste Zeile ist der Titel, optional eine Zeile files: a, b.',
  'pkg.splitGo': 'Aufteilen und diese Aufgabe abbrechen',
  'pkg.manual': 'Von Hand reparieren',
  'pkg.manualHelp':
    'Fix auf den Branch pushen, dann übernehmen. Der Worker prüft und integriert den gepushten Stand.',
  'pkg.manualGo': 'Fix übernehmen',
};

export type Lang = 'en' | 'de';
const dicts: Record<Lang, Record<Key, string>> = { en, de };
const STORE = 'factory.lang';

let lang = $state<Lang>('en');

export const i18n = {
  get lang() {
    return lang;
  },
  set(l: Lang) {
    lang = l;
    localStorage.setItem(STORE, l);
    document.documentElement.lang = l;
  },
  /** Reads the stored choice; call once in the browser. */
  load() {
    const l = localStorage.getItem(STORE);
    if (l === 'en' || l === 'de') i18n.set(l);
  },
};

export function t(key: Key, vars: Record<string, string | number> = {}): string {
  return dicts[lang][key].replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/** Translates a key built at runtime (stage keys, reason codes); unknown keys fall back. */
export const tk = (key: string, fallback: Key, vars?: Record<string, string | number>) =>
  t(key in en ? (key as Key) : fallback, vars);

export const step = (s: AgentStep) => t(`step.${s.do}` as Key, { w: s.what ?? '' });

export function ago(d: Date | string): string {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return t('time.now');
  if (m < 60) return t('time.min', { n: m });
  if (m < 1440) return t('time.h', { n: Math.round(m / 60) });
  return t('time.d', { n: Math.round(m / 1440) });
}

export const clock = (d: Date | string) =>
  new Date(d).toLocaleTimeString(lang === 'de' ? 'de-DE' : 'en-GB', { hour: '2-digit', minute: '2-digit' });

const REVIEWERS: Record<string, Key> = {
  CODE_ARCH: 'rev.code',
  UX_A11Y: 'rev.ux',
  SECURITY: 'stage.security',
};
export const reviewer = (kind: string) => (REVIEWERS[kind] ? t(REVIEWERS[kind]) : kind);

export type Why = { code: string; rounds: number; detail: string; findings: number; reviewer: string };
/** Why a task waits for a person, in plain words. */
export function reason(stage: string, w: Why): string {
  if (stage === 'approve') return t('needs.approve');
  const head = tk(`reason.${w.code}`, 'reason.other', { n: w.rounds });
  const tail = w.findings
    ? t('reason.findings', { who: reviewer(w.reviewer), n: w.findings })
    : w.detail
      ? t('reason.last', { text: w.detail })
      : '';
  return `${head} ${tail}`.trim();
}
