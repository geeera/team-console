import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrivateSandbox, jobSocketPathOf } from '../backends/sandbox';
import { listedLaunchOf } from '../claude/listed-launch';
import { promptOf } from '../claude/prompts';
import { JOB_API_URL } from '../env/env-builder';

/**
 * What the product-team plugin relies on of a runner job (#1567). The plugin's scripts and skills are written against
 * these paths and values; a change here is a change of the plugin's contract and needs a plugin release with it.
 */

const JOB_ID = '01HZY0000000000000000000AA';

describe('the runner job as the plugin sees it', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'contract-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('lays a job out as <runner home>/jobs/<job id>/{home,tmp,clone,sock}', async () => {
    const sandbox = await createPrivateSandbox(home, { jobId: JOB_ID, projectSlug: 'team-console' });
    const root = join(home, 'jobs', JOB_ID);
    expect(sandbox).toMatchObject({
      root,
      home: join(root, 'home'),
      tmp: join(root, 'tmp'),
      clone: join(root, 'clone'),
      socketDir: join(root, 'sock'),
    });
  });

  it('puts the console socket at sock/tc.sock', () => {
    expect(jobSocketPathOf({ socketDir: join('/r', 'jobs', JOB_ID, 'sock') })).toBe(
      `/r/jobs/${JOB_ID}/sock/tc.sock`,
    );
  });

  it('names the console API http://tc/api/v1, which the socket serves', () => {
    expect(JOB_API_URL).toBe('http://tc/api/v1');
  });

  it("spells chat's commands and skill file relative to the clone, the session's working directory", () => {
    const { commands, skill } = listedLaunchOf('chat');
    for (const { command } of commands) {
      expect(command).toMatch(/^\.claude\/product-team\/scripts\/[a-z-]+ /);
    }
    const prompt = promptOf({
      job: { kind: 'chat', role: 'pm', items: [], projectSlug: 'team-console' },
      pluginRoot: '/r/plugin/abc',
    });
    expect(prompt).toContain(`Its instructions are in .claude/skills/${skill}/SKILL.md:`);
  });
});
