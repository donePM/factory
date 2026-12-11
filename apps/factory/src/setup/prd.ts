export type PrdItem = { title: string; body: string };

type Section = { title: string; lines: string[] };

// Phases are H2 sections named "Phase N…" or "vN…" (e.g. "## v1: Funktionale Anforderungen").
const PHASE = /^(phase\s*\d+|v\d+)\b/i;

/** Splits markdown at one heading level, ignoring headings inside code fences. */
function split(lines: string[], level: number): { intro: string[]; sections: Section[] } {
  const marker = `${'#'.repeat(level)} `;
  const intro: string[] = [];
  const sections: Section[] = [];
  let fenced = false;
  for (const line of lines) {
    if (line.trimStart().startsWith('```')) fenced = !fenced;
    if (!fenced && line.startsWith(marker))
      sections.push({ title: line.slice(marker.length).trim(), lines: [] });
    else (sections.at(-1)?.lines ?? intro).push(line);
  }
  return { intro, sections };
}

const text = (lines: string[]) => lines.join('\n').trim();

/**
 * One work item per PRD phase; a phase with H3 subsections gives one item per subsection, each with
 * the phase intro, so the planner gets slices it can split further (kind prd).
 */
export function prdItems(markdown: string): PrdItem[] {
  return split(markdown.split('\n'), 2)
    .sections.filter((s) => PHASE.test(s.title))
    .flatMap((phase) => {
      const { intro, sections } = split(phase.lines, 3);
      if (!sections.length) return [{ title: phase.title, body: text(phase.lines) }];
      return sections.map((s) => ({
        title: `${phase.title} – ${s.title}`,
        body: [text(intro), `### ${s.title}\n\n${text(s.lines)}`].filter(Boolean).join('\n\n'),
      }));
    });
}
