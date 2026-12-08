import { pyListRepr } from './python-text';

const BRANCH_OPERATIONS: ReadonlySet<string> = new Set(
  [
    ['dev', 'stage'],
    ['stage', 'main'],
    ['stage', 'dev'],
    ['main', 'stage'],
    ['main', 'dev'],
  ].map(([head, base]) => `${String(head)}\u0000${String(base)}`),
);

/**
 * '' when a merge may skip the verdicts, else the reason it may not. Allowed: the fixed branch operations of the
 * release flow (cut, release, back-merges), and the plugin's self-update PR into dev when every changed file is
 * generated team tooling under `.claude/`.
 */
export function ciOnlyAllowed(head: string, base: string, files: readonly string[]): string {
  if (BRANCH_OPERATIONS.has(`${head}\u0000${base}`)) {
    return '';
  }
  if (head.startsWith('chore/product-team-')) {
    if (base !== 'dev') {
      return 'the self-update PR must target dev';
    }
    const outside = files.filter((file) => !file.startsWith('.claude/'));
    return outside.length > 0
      ? `the self-update PR changes files outside .claude/: ${pyListRepr(outside.slice(0, 3))}`
      : '';
  }
  return `${head} → ${base} is not a branch operation`;
}
