/** The literal directory prefix of a glob: everything before the first segment with a wildcard. */
export function literalPrefix(glob: string): string {
  const segments = glob.replace(/^\.\//, '').split('/');
  const literal: string[] = [];
  for (const seg of segments) {
    if (/[*?[\]{}!]/.test(seg)) break;
    literal.push(seg);
  }
  return literal.join('/');
}

function prefixesOverlap(a: string, b: string): boolean {
  if (a === '' || b === '') return true;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/** The paths a package may touch: its scope hints plus the files its plan expects (doc 10 §1). */
export function packageScope(p: {
  scope_hints_json: readonly string[];
  estimated_files_json: readonly string[] | null;
}): string[] {
  return [...p.scope_hints_json, ...(p.estimated_files_json ?? [])];
}

/**
 * Decision 11: two packages collide when any pair of their scope globs has overlapping literal prefixes.
 * Empty scope hints never block.
 */
export function scopesOverlap(a: readonly string[], b: readonly string[]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return a.some((ga) => b.some((gb) => prefixesOverlap(literalPrefix(ga), literalPrefix(gb))));
}
