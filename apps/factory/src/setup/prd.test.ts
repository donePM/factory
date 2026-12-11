import { describe, expect, it } from 'vitest';
import { prdItems } from './prd.ts';

const prd = `# PRD Folio

## Architektur
Swift und WebView.

## Phase 0: Spikes
- Spike A
- Spike B

## v1: Funktionale Anforderungen
Gilt für alle.

### Dateien
- FR-1.1

### Quick Look
- FR-1.2
\`\`\`
## kein Heading im Codeblock
\`\`\`

## Non-Goals v1
- nichts
`;

describe('prdItems', () => {
  it('makes one item per phase, or per subsection when the phase has some', () => {
    const items = prdItems(prd);
    expect(items.map((i) => i.title)).toEqual([
      'Phase 0: Spikes',
      'v1: Funktionale Anforderungen – Dateien',
      'v1: Funktionale Anforderungen – Quick Look',
    ]);
    expect(items[0]?.body).toContain('Spike B');
    // The phase intro belongs to every subsection, code blocks stay whole.
    expect(items[2]?.body).toContain('Gilt für alle.');
    expect(items[2]?.body).toContain('## kein Heading im Codeblock');
    expect(items[1]?.body).not.toContain('FR-1.2');
  });

  it('finds no phases in a PRD without phase headings', () => {
    expect(prdItems('# X\n\n## Version 3 von X\n\n### v3: Mehr\n')).toEqual([]);
  });
});
