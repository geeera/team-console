import { mkdirSync } from 'node:fs';
import { expect, requireLocalStack, test } from './support/fixtures';
import { clearFakeMilestones, seed } from './support/stack';

// Throwaway (not committed): screenshots of the key screens in one language, plus a cut-text scan.
const LANG = process.env['SHOT_LANG'] ?? 'de';
const OUT = process.env['SHOT_DIR'] ?? '/tmp/shots';
const SCREENS: ReadonlyArray<readonly [string, string]> = [
  ['needs-you', '/needs-you'],
  ['board', '/p/team-console/board'],
  ['overview', '/overview'],
  ['settings', '/settings'],
  ['runners', '/settings/runners'],
  ['team', '/settings/projects/team-console/team'],
  ['run', '/p/team-console/run'],
];

function cutTextOf(): string[] {
  const out: string[] = [];
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('main *, nav *, header *'))) {
    if (el.offsetParent === null || el.closest('[aria-hidden="true"], .tc-sr-only')) continue;
    const style = getComputedStyle(el);
    const clips =
      style.overflow !== 'visible' || style.overflowX !== 'visible' || style.textOverflow === 'ellipsis';
    if (clips && el.scrollWidth > el.clientWidth + 1 && el.textContent?.trim()) {
      out.push(
        `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}: «${el.textContent.trim().slice(0, 50)}»`,
      );
    }
    // A button/chip/tab whose text sticks out of its own box.
    if (el.matches('button, a[tc-button], tc-chip, [role="tab"]') && el.scrollWidth > el.clientWidth + 1) {
      out.push(`overflow ${el.tagName.toLowerCase()}: «${el.textContent?.trim().slice(0, 50)}»`);
    }
  }
  return out;
}

test.beforeEach(async ({ stack }) => {
  requireLocalStack(stack);
  await clearFakeMilestones(stack, 'geeera/team-console');
  await seed(stack, ['geeera/team-console']);
});

test(`screens in ${LANG}`, async ({ page }, info) => {
  mkdirSync(OUT, { recursive: true });
  await page.goto('/settings');
  await page.getByTestId(`lang-${LANG}`).click();
  await expect(page.locator('html')).toHaveAttribute('lang', LANG);
  const cuts: string[] = [];
  for (const [name, path] of SCREENS) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${OUT}/${LANG}-${info.project.name}-${name}.png`, fullPage: false });
    for (const hit of await page.evaluate(cutTextOf)) cuts.push(`${name}: ${hit}`);
  }
  console.log(`CUT[${LANG}/${info.project.name}] ${cuts.length}\n${cuts.join('\n')}`);
});
