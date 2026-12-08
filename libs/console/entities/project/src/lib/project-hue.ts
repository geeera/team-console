/** The six role hues (`--role-*`, tokens.css § 11b); a project borrows one as its own colour under «Пульт». */
export type ProjectHue = 'intake' | 'plan' | 'build' | 'check' | 'guard' | 'ship';

export const PROJECT_HUES: readonly ProjectHue[] = ['intake', 'plan', 'build', 'check', 'guard', 'ship'];

/**
 * A project's hue (#1182, the #1160 design): stable per slug, so a project keeps its colour across devices and reloads
 * with nothing stored. FNV-1a over the slug's UTF-16 units; any spread is fine, it only has to be fixed.
 */
export function projectHueOf(slug: string): ProjectHue {
  let hash = 0x811c9dc5;
  for (let index = 0; index < slug.length; index += 1) {
    hash ^= slug.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return PROJECT_HUES[hash % PROJECT_HUES.length] ?? 'intake';
}
