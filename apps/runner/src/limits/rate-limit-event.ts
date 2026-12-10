import { isLimitStatus, isLimitWindow, type LimitStatus, type LimitWindow } from '@shared/contracts';

/**
 * The CLI's `{"type":"rate_limit_event","rate_limit_info":{…}}` line (#1326 S1; slice-0 spike on CLI 2.1.322), read
 * into numbers and enums. Documented: `status`, `resetsAt` (unix seconds), `rateLimitType`, optional `utilization` —
 * all of the limiting window. `@internal`, so optional here: `unifiedWindows.{five_hour,seven_day,…}` with each
 * window's `utilization`, `resetsAt`, `status`. Anything else in the line is never read. Unknown enum values are dropped
 * and counted; a malformed number is `null`. Never throws.
 */

export interface StreamWindowReading {
  readonly window: LimitWindow;
  readonly status: LimitStatus | null;
  readonly utilization: number | null;
  readonly resetsAt: string | null;
}

export interface StreamRateLimit {
  /** The limiting window's status, `null` when absent or unknown. */
  readonly status: LimitStatus | null;
  readonly resetsAt: string | null;
  readonly rateLimitType: LimitWindow | null;
  readonly utilization: number | null;
  /** `unifiedWindows`, when the CLI sent it; empty otherwise. */
  readonly windows: readonly StreamWindowReading[];
  /** Enum values (a window name, a status) this runner does not know, dropped. */
  readonly unknown: number;
  /** `rate_limit_info`'s member names and JSON types (never values), for the live-shape log. */
  readonly shape: string;
}

/** Above this the number is not a usage fraction (the contract refuses it too). */
const UTILIZATION_MAX = 10;
/** Unix seconds this far ahead are not a window reset (the contract allows 8 days). */
const RESET_SECONDS_MAX = 4_102_444_800; // 2100-01-01
const SHAPE_KEY = /^[A-Za-z0-9_]{1,40}$/;
const SHAPE_KEYS_MAX = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A fraction rounded to 4 decimals, or `null` when it is not a sane one. */
function utilizationOf(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > UTILIZATION_MAX) {
    return null;
  }
  return Math.round(value * 1e4) / 1e4;
}

/** Unix seconds → ISO instant; `null` for anything else. */
function resetOf(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > RESET_SECONDS_MAX) {
    return null;
  }
  return new Date(Math.round(value) * 1000).toISOString();
}

function jsonTypeOf(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value;
}

/** `name:type` per member, sorted; a member whose name is not a plain identifier counts as `?` (it is never echoed). */
export function shapeOf(info: Record<string, unknown>): string {
  const keys = Object.keys(info);
  const parts = keys
    .filter((key) => SHAPE_KEY.test(key))
    .slice(0, SHAPE_KEYS_MAX)
    .map((key) => {
      const value = info[key];
      if (key === 'unifiedWindows' && isRecord(value)) {
        const inner = Object.keys(value)
          .filter((name) => SHAPE_KEY.test(name))
          .slice(0, SHAPE_KEYS_MAX)
          .map((name) => {
            const window = value[name];
            const fields = isRecord(window)
              ? Object.keys(window)
                  .filter((field) => SHAPE_KEY.test(field))
                  .slice(0, SHAPE_KEYS_MAX)
                  .map((field) => `${field}:${jsonTypeOf(window[field])}`)
                  .sort()
                  .join(',')
              : jsonTypeOf(window);
            return `${name}{${fields}}`;
          })
          .sort()
          .join(';');
        return `${key}{${inner}}`;
      }
      return `${key}:${jsonTypeOf(value)}`;
    })
    .sort();
  const odd = keys.filter((key) => !SHAPE_KEY.test(key)).length;
  return odd === 0 ? parts.join(' ') : `${parts.join(' ')} ?:${String(odd)}`;
}

export function rateLimitOf(line: Record<string, unknown>): StreamRateLimit | null {
  const info = line['rate_limit_info'];
  if (!isRecord(info)) {
    return null;
  }
  let unknown = 0;
  const statusOf = (value: unknown): LimitStatus | null => {
    if (value === undefined || value === null) {
      return null;
    }
    if (isLimitStatus(value)) {
      return value;
    }
    unknown += 1;
    return null;
  };
  const status = statusOf(info['status']);
  const type = info['rateLimitType'];
  let rateLimitType: LimitWindow | null = null;
  if (isLimitWindow(type)) {
    rateLimitType = type;
  } else if (type !== undefined && type !== null) {
    unknown += 1;
  }
  const windows: StreamWindowReading[] = [];
  const unified = info['unifiedWindows'];
  if (isRecord(unified)) {
    for (const [name, value] of Object.entries(unified)) {
      if (!isLimitWindow(name)) {
        unknown += 1;
        continue;
      }
      if (!isRecord(value)) {
        continue;
      }
      windows.push({
        window: name,
        status: statusOf(value['status']),
        utilization: utilizationOf(value['utilization']),
        resetsAt: resetOf(value['resetsAt']),
      });
    }
  }
  return {
    status,
    resetsAt: resetOf(info['resetsAt']),
    rateLimitType,
    utilization: utilizationOf(info['utilization']),
    windows,
    unknown,
    shape: shapeOf(info),
  };
}
