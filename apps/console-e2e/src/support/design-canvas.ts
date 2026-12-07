import type { Locator, Page } from '@playwright/test';
import { expect } from './fixtures';

/** The phone layout starts below 520 px (`BREAKPOINTS.phone`). */
export function isPhoneViewport(page: Page): boolean {
  return (page.viewportSize()?.width ?? 0) < 520;
}

/** A feature's frame on the Artifacts canvas (#780 S5). */
export function canvasFrame(page: Page, issue: number): Locator {
  return page.locator(`[data-testid="canvas-frame"][data-issue="${issue}"]`);
}

/** The first screen of a feature in board order on one device row (`mac` or `phone`). */
export function canvasShot(page: Page, issue: number, device: 'mac' | 'phone'): Locator {
  return page.locator(`[data-testid="canvas-shot"][data-stop^="${issue}:"][data-stop$=":${device}"]`).first();
}

/** Opens the canvas on a feature (`?f=`): the camera fits its frame, so its screens draw. */
export async function openCanvasAt(page: Page, slug: string, issue: number): Promise<void> {
  await page.goto(`/p/${slug}/artifacts?f=${issue}`);
  await expect(canvasFrame(page, issue)).toBeVisible();
}

/**
 * Opens a design's viewer from the canvas, as the owner does from the keyboard: the first screen of the device the
 * page is on, Enter. Returns the screen, which gets the focus back when the viewer closes.
 */
export async function openDesignFromCanvas(page: Page, slug: string, issue: number): Promise<Locator> {
  await openCanvasAt(page, slug, issue);
  const shot = canvasShot(page, issue, isPhoneViewport(page) ? 'phone' : 'mac');
  await expect(shot).toBeVisible();
  await shot.focus();
  await page.keyboard.press('Enter');
  return shot;
}
