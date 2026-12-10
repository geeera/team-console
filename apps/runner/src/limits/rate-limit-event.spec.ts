import { parseStreamLine, UNPARSED_RATE_LIMIT_LINE } from '../claude/stream-json';
import { rateLimitOf, shapeOf } from './rate-limit-event';

// #1326 S1: the CLI's `rate_limit_event` (slice-0 spike, CLI 2.1.322) read into numbers and enums only.

const RESET_5H = 1_765_386_000; // 2025-12-10T17:00:00Z
const RESET_7D = 1_765_670_400;
const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

const line = (info: unknown): string =>
  JSON.stringify({
    type: 'rate_limit_event',
    session_id: '6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5',
    rate_limit_info: info,
  });

describe('rate_limit_event parsing', () => {
  it('reads a subscription event with unifiedWindows: the limiting window and each window’s numbers', () => {
    const parsed = parseStreamLine(
      line({
        status: 'allowed_warning',
        resetsAt: RESET_5H,
        rateLimitType: 'five_hour',
        utilization: 0.81234,
        overageStatus: 'allowed',
        unifiedWindows: {
          five_hour: {
            utilization: 0.81234,
            resetsAt: RESET_5H,
            status: 'allowed_warning',
            surpassedThreshold: 0.8,
          },
          seven_day: { utilization: 0.4, resetsAt: RESET_7D, status: 'allowed' },
          seven_day_overage_included: { utilization: 1.05, resetsAt: RESET_7D, status: 'allowed' },
        },
      }),
    );
    expect(parsed.events).toEqual([]);
    expect(parsed.text).toBe('');
    expect(parsed.sessionId).toBe('6f1c2d3e-4a5b-4c6d-8e7f-90a1b2c3d4e5');
    expect(parsed.rateLimit).toEqual({
      status: 'allowed_warning',
      resetsAt: iso(RESET_5H),
      rateLimitType: 'five_hour',
      utilization: 0.8123,
      windows: [
        { window: 'five_hour', status: 'allowed_warning', utilization: 0.8123, resetsAt: iso(RESET_5H) },
        { window: 'seven_day', status: 'allowed', utilization: 0.4, resetsAt: iso(RESET_7D) },
        {
          window: 'seven_day_overage_included',
          status: 'allowed',
          utilization: 1.05,
          resetsAt: iso(RESET_7D),
        },
      ],
      unknown: 0,
      shape:
        'overageStatus:string rateLimitType:string resetsAt:number status:string unifiedWindows{five_hour{resetsAt:number,status:string,surpassedThreshold:number,utilization:number};seven_day_overage_included{resetsAt:number,status:string,utilization:number};seven_day{resetsAt:number,status:string,utilization:number}} utilization:number',
    });
  });

  it('reads a status-only event (no unifiedWindows, no utilization)', () => {
    expect(
      parseStreamLine(line({ status: 'rejected', resetsAt: RESET_5H, rateLimitType: 'seven_day_opus' }))
        .rateLimit,
    ).toEqual({
      status: 'rejected',
      resetsAt: iso(RESET_5H),
      rateLimitType: 'seven_day_opus',
      utilization: null,
      windows: [],
      unknown: 0,
      shape: 'rateLimitType:string resetsAt:number status:string',
    });
  });

  it('drops and counts unknown windows and statuses, keeps the rest', () => {
    const parsed = rateLimitOf({
      rate_limit_info: {
        status: 'throttled',
        rateLimitType: 'one_hour',
        unifiedWindows: {
          five_hour: { utilization: 0.2, resetsAt: RESET_5H, status: 'paused' },
          ninety_day: { utilization: 0.1 },
          seven_day: { utilization: 0.3, resetsAt: RESET_7D, status: 'allowed' },
        },
      },
    });
    expect(parsed).toMatchObject({
      status: null,
      rateLimitType: null,
      windows: [
        { window: 'five_hour', status: null, utilization: 0.2 },
        { window: 'seven_day', status: 'allowed', utilization: 0.3 },
      ],
      unknown: 4,
    });
  });

  it('makes malformed numbers null and never throws on garbage', () => {
    expect(
      rateLimitOf({
        rate_limit_info: {
          status: 'allowed',
          rateLimitType: 'five_hour',
          resetsAt: '2026-12-10T17:00:00Z',
          utilization: -1,
          unifiedWindows: {
            five_hour: 'full',
            seven_day: { utilization: 99, resetsAt: Number.NaN, status: 'allowed' },
          },
        },
      }),
    ).toMatchObject({
      resetsAt: null,
      utilization: null,
      windows: [{ window: 'seven_day', status: 'allowed', utilization: null, resetsAt: null }],
    });
    for (const info of [undefined, null, 'rejected', 7, ['allowed']]) {
      expect(
        parseStreamLine(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: info })).rateLimit,
      ).toBeNull();
    }
    expect(parseStreamLine(JSON.stringify({ type: 'rate_limit_event' })).rateLimit).toBeNull();
  });

  it('carries no rate limit on any other line (an API-key session never emits the event)', () => {
    const lines = [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'rate_limit_info' }] },
      }),
      JSON.stringify({ type: 'result', subtype: 'success', result: 'ok', total_cost_usd: 0.1 }),
      'plain text',
    ];
    for (const raw of lines) {
      expect(parseStreamLine(raw).rateLimit).toBeNull();
    }
  });

  it('describes the shape by member names and JSON types, never a value or an odd name', () => {
    const shape = shapeOf({
      status: 'allowed',
      utilization: 0.5,
      overageDisabledReason: null,
      extra: ['x'],
      'sk-ant-api03-secret': 'value',
      nested: { secret: 'value' },
    });
    expect(shape).toBe(
      'extra:array nested:object overageDisabledReason:null status:string utilization:number ?:1',
    );
    expect(shape).not.toContain('value');
    expect(shape).not.toContain('allowed');
    expect(shape).not.toContain('secret');
  });

  // QA on #1398: a broken usage event must not reach the job log as raw text.
  it('logs a fixed marker, and none of the line, for a rate_limit_event that is not valid JSON', () => {
    const broken =
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","account":"secret-value"';
    const parsed = parseStreamLine(broken);
    expect(parsed.text).toBe('');
    expect(parsed.rateLimit).toBeNull();
    expect(parsed.events).toEqual([expect.objectContaining({ level: 'warn' })]);
    expect(JSON.stringify(parsed.events)).toContain(UNPARSED_RATE_LIMIT_LINE);
    expect(JSON.stringify(parsed.events)).not.toContain('secret-value');
    expect(JSON.stringify(parsed.events)).not.toContain('rejected');
  });

  it('still keeps any other non-JSON line as a plain log line', () => {
    expect(parseStreamLine('Warning: something odd').text).toBe('Warning: something odd');
  });
});
