import { TestBed } from '@angular/core/testing';
import { RUNNER_HELP_KEY, RunnerHelpMemory, shownProblemsOf } from './runner-help-memory';

describe('shownProblemsOf (#1552)', () => {
  it('reads known problems only, and anything else as nothing shown', () => {
    expect(shownProblemsOf(null)).toEqual([]);
    expect(shownProblemsOf('not json')).toEqual([]);
    expect(shownProblemsOf('{"shown":"offline"}')).toEqual([]);
    expect(shownProblemsOf('[]')).toEqual([]);
    expect(shownProblemsOf('{"shown":["offline","bogus","offline",3,"no-runner"]}')).toEqual([
      'offline',
      'no-runner',
    ]);
  });
});

describe('RunnerHelpMemory (#1552)', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('remembers each state once per session, in sessionStorage', () => {
    const memory = TestBed.inject(RunnerHelpMemory);
    expect(memory.wasShown('outdated')).toBe(false);
    memory.markShown('outdated');
    memory.markShown('outdated');
    expect(memory.wasShown('outdated')).toBe(true);
    expect(memory.wasShown('offline')).toBe(false);
    expect(JSON.parse(sessionStorage.getItem(RUNNER_HELP_KEY) ?? 'null')).toEqual({ shown: ['outdated'] });
  });

  it('keeps the memory for the page when storage refuses the write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const memory = TestBed.inject(RunnerHelpMemory);
    memory.markShown('offline');
    expect(memory.wasShown('offline')).toBe(true);
  });
});
