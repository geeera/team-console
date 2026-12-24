import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

/** A laid-out box in viewport pixels. */
export interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) {
    throw new Error(`${String(locator)} has no box`);
  }
  return {
    left: box.x,
    right: box.x + box.width,
    top: box.y,
    bottom: box.y + box.height,
    width: box.width,
    height: box.height,
  };
}

/** Runs in the page: what reaches past the viewport sideways, the document itself or the shell's clipped column. */
export function sidewaysOverflowOf(): string[] {
  const found: string[] = [];
  const root = document.documentElement;
  if (root.scrollWidth > root.clientWidth) {
    found.push(`document ${String(root.scrollWidth)}px in ${String(root.clientWidth)}px`);
  }
  // `<main>` clips (overflow-x: clip) as a guard; content past it would be cut, not scrolled, so it counts too.
  const main = document.querySelector<HTMLElement>('#tc-main');
  if (main !== null && main.scrollWidth > main.clientWidth + 1) {
    found.push(`main ${String(main.scrollWidth)}px in ${String(main.clientWidth)}px`);
  }
  const bar = document.querySelector<HTMLElement>('header.shell__bar');
  if (bar !== null && bar.scrollWidth > bar.clientWidth + 1) {
    found.push(`top bar ${String(bar.scrollWidth)}px in ${String(bar.clientWidth)}px`);
  }
  return found;
}

export async function expectNoSidewaysOverflow(page: Page, what: string): Promise<void> {
  expect(await page.evaluate(sidewaysOverflowOf), `${what}: nothing past the viewport sideways`).toEqual([]);
}

/** A length token (`--space-4`) as the page resolves it, in px. */
export async function tokenPx(page: Page, token: `--${string}`): Promise<number> {
  return page.evaluate((name) => {
    const probe = document.createElement('div');
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.width = `var(${name})`;
    document.body.appendChild(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
  }, token);
}
