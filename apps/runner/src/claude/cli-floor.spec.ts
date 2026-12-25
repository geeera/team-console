import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRunnerWorkflowPins } from '@shared/actions-workflow';
import { CLAUDE_CLI_FLOOR, meetsCliFloor } from './cli-floor';

/**
 * The CLI floor (#1567) is the version the runner ships: the image's `CLAUDE_CODE_VERSION` and the Actions template's.
 * A pin bump fails here until the floor moves with it, after the command lists were checked on the new version.
 */

const app = join(import.meta.dirname, '..', '..');

describe('CLAUDE_CLI_FLOOR', () => {
  it('is the Claude Code version the runner image pins', () => {
    const dockerfile = readFileSync(join(app, 'Dockerfile'), 'utf8');
    expect(/^ARG CLAUDE_CODE_VERSION=(\S+)$/m.exec(dockerfile)?.[1]).toBe(CLAUDE_CLI_FLOOR);
  });

  it('is the Claude Code version the Actions template pins', () => {
    const template = readFileSync(join(app, 'templates', 'team-console-runner.yml'), 'utf8');
    expect(readRunnerWorkflowPins(template).claudeCode).toBe(CLAUDE_CLI_FLOOR);
  });
});

describe('meetsCliFloor', () => {
  it.each(['2.1.325', '2.1.326', '2.1.1000', '2.2.0', '3.0.0', '2.1.325+build.7'])('admits %s', (found) => {
    expect(meetsCliFloor(found, '2.1.325')).toBe(true);
  });

  // `2.1.99` and `2.1.4` sort above `2.1.325` as text: the comparison is numeric.
  it.each(['2.1.324', '2.1.99', '2.1.4', '2.0.999', '1.9.9', '2.1.325-beta.1'])('refuses %s', (found) => {
    expect(meetsCliFloor(found, '2.1.325')).toBe(false);
  });

  it.each(['', 'latest', '2.1', 'v2.1.325', '2.1.325 (Claude Code)'])('refuses an unparsable %j', (found) => {
    expect(meetsCliFloor(found, '2.1.325')).toBe(false);
  });

  it('defaults to the runner floor', () => {
    expect(meetsCliFloor(CLAUDE_CLI_FLOOR)).toBe(true);
  });
});
