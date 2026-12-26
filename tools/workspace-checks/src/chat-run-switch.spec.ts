import { workspaceRoot } from '@nx/devkit';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * #1553 slice 3: the chat's start ships switched off by one constant in the api Worker
 * (`apps/api/src/chat/chat-run-switch.ts`). Only specs and the api's test kits may override it, so no request path and
 * no other source can switch it on; the constant itself is what a release changes.
 */

const SWITCH = 'apps/api/src/chat/chat-run-switch.ts';

function sourcesUnder(dir: string): string[] {
  return readdirSync(join(workspaceRoot, dir), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(?:ts|mts|js|mjs)$/.test(entry.name))
    .map((entry) => relative(workspaceRoot, join(entry.parentPath, entry.name)));
}

describe('the chat start switch', () => {
  it('ships off', () => {
    expect(readFileSync(join(workspaceRoot, SWITCH), 'utf8')).toMatch(
      /^export const CHAT_RUN_START_ENABLED = false;$/m,
    );
  });

  it('is overridden only by specs and test kits', () => {
    const callers = ['apps', 'libs']
      .flatMap(sourcesUnder)
      .filter((path) => !path.includes('node_modules') && path !== SWITCH)
      .filter((path) => readFileSync(join(workspaceRoot, path), 'utf8').includes('setChatRunStartForSpecs'));
    expect(callers.filter((path) => !path.endsWith('.spec.ts') && !path.includes('/src/testing/'))).toEqual(
      [],
    );
  });
});
