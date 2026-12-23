import { RunnerHelpEntry } from './runner-help-entry';

describe('RunnerHelpEntry (#1552)', () => {
  it('shows the problem it is told and opens through the attached opener with the origin', () => {
    const entry = new RunnerHelpEntry();
    const opener = vi.fn();
    const origin = document.createElement('button');
    entry.open(origin);
    expect(opener).not.toHaveBeenCalled();

    const detach = entry.attach(opener);
    entry.show('offline');
    expect(entry.problem()).toBe('offline');
    entry.open(origin);
    expect(opener).toHaveBeenCalledWith(origin);

    detach();
    expect(entry.problem()).toBeNull();
    entry.open(origin);
    expect(opener).toHaveBeenCalledTimes(1);
  });

  it('keeps a newer opener when an older one detaches', () => {
    const entry = new RunnerHelpEntry();
    const older = vi.fn();
    const newer = vi.fn();
    const detachOlder = entry.attach(older);
    entry.attach(newer);
    entry.show('outdated');
    detachOlder();
    expect(entry.problem()).toBe('outdated');
    entry.open(null);
    expect(newer).toHaveBeenCalledWith(null);
    expect(older).not.toHaveBeenCalled();
  });
});
