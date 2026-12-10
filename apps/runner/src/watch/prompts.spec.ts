import {
  HANDOFF_MARKER,
  HANDOFF_MAX_TURNS,
  HANDOFF_PROMPT,
  NUDGE_MAX_TURNS,
  RESTART_LINE,
  SILENT_PROMPT,
  STALL_PROMPT,
} from './prompts';

describe('the watcher’s prompts (#1320, threat model C8)', () => {
  it.each([
    ['HANDOFF_PROMPT', HANDOFF_PROMPT],
    ['RESTART_LINE', RESTART_LINE],
    ['STALL_PROMPT', STALL_PROMPT],
    ['SILENT_PROMPT', SILENT_PROMPT],
  ])('%s is one constant line with no placeholder, item number or shell syntax', (_name, prompt) => {
    expect(prompt).not.toMatch(/[\n\r]/);
    expect(prompt).not.toContain('$');
    expect(prompt).not.toMatch(/#\d/);
    expect(prompt).not.toMatch(/\{\{|\}\}|%s/);
    expect(prompt).not.toMatch(/^-/);
  });

  it('asks for the sections and ends on the exact marker line', () => {
    for (const section of [
      '## Scope and status',
      '## Open pull requests and branches',
      '## Running at handoff',
      '## Queue',
      '## Rules in force',
      '## Owner decisions',
    ]) {
      expect(HANDOFF_PROMPT).toContain(section);
    }
    expect(HANDOFF_PROMPT).toContain(`\`${HANDOFF_MARKER}\``);
    expect(HANDOFF_MAX_TURNS).toBe(3);
  });

  it('names the environment variable, never a path or content', () => {
    expect(RESTART_LINE).toContain('TC_HANDOFF_FILE');
    expect(RESTART_LINE).not.toContain('/');
  });

  it.each([
    ['STALL_PROMPT', STALL_PROMPT],
    ['SILENT_PROMPT', SILENT_PROMPT],
  ])('%s names no item, path, variable or marker value (#1320 S2)', (_name, prompt) => {
    expect(prompt).not.toContain('/');
    expect(prompt).not.toMatch(/\b[A-Z][A-Z0-9]+_[A-Z0-9_]+\b/);
    expect(prompt).not.toMatch(/next:/);
    expect(prompt).toContain('required last line');
  });

  it('bounds a stall nudge to a short turn', () => {
    expect(NUDGE_MAX_TURNS).toBe(3);
  });
});
