import { TestBed } from '@angular/core/testing';
import {
  ANALYTICS_MEMORY_STORAGE,
  ANALYTICS_SEEN_MAX,
  AnalyticsMemory,
  parseAnalyticsMemory,
  type AnalyticsMemoryStorage,
} from './analytics-memory';

describe('AnalyticsMemory', () => {
  let stored: string | null;

  function setup(storage: Partial<AnalyticsMemoryStorage> = {}): AnalyticsMemory {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ANALYTICS_MEMORY_STORAGE,
          useValue: {
            read: () => stored,
            write: (value: string) => {
              stored = value;
            },
            ...storage,
          },
        },
      ],
    });
    return TestBed.inject(AnalyticsMemory);
  }

  beforeEach(() => {
    stored = null;
  });

  it('starts empty and keeps the scope, range and tables for the next visit', () => {
    const memory = setup();
    expect(memory.state()).toEqual({ project: null, range: null, tables: [], mergedSeen: {} });
    memory.setChoice('tc', '7d');
    memory.setTables(['quality']);
    expect(parseAnalyticsMemory(stored)).toEqual({
      project: 'tc',
      range: '7d',
      tables: ['quality'],
      mergedSeen: {},
    });
  });

  it('writes nothing when the choice does not change', () => {
    const write = vi.fn();
    const memory = setup({ write });
    memory.setChoice(null, '30d');
    memory.setChoice(null, '30d');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('remembers merged counts per scope and range, keeping only the newest keys', () => {
    const memory = setup();
    for (let i = 0; i < ANALYTICS_SEEN_MAX + 3; i += 1) {
      memory.markMergedSeen(`p${String(i)}|30d`, i);
    }
    expect(Object.keys(memory.state().mergedSeen)).toHaveLength(ANALYTICS_SEEN_MAX);
    expect(memory.mergedSeen(`p${String(ANALYTICS_SEEN_MAX + 2)}|30d`)).toBe(ANALYTICS_SEEN_MAX + 2);
    expect(memory.mergedSeen('p0|30d')).toBeUndefined();
  });

  it('keeps working when storage refuses to write', () => {
    const memory = setup({
      write: () => {
        throw new Error('QuotaExceededError');
      },
    });
    memory.setChoice('tc', '90d');
    expect(memory.state().range).toBe('90d');
  });
});

describe('parseAnalyticsMemory', () => {
  it('starts fresh on garbage or a wrong shape', () => {
    const empty = { project: null, range: null, tables: [], mergedSeen: {} };
    expect(parseAnalyticsMemory('{not json')).toEqual(empty);
    expect(
      parseAnalyticsMemory(JSON.stringify({ project: 1, range: '7d', tables: [], mergedSeen: {} })),
    ).toEqual(empty);
    expect(
      parseAnalyticsMemory(
        JSON.stringify({ project: null, range: '7d', tables: [], mergedSeen: { a: 'x' } }),
      ),
    ).toEqual(empty);
  });
});
