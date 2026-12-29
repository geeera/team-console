import type { JobState } from '@shared/contracts';
import { chatDedupeKeyOf, chatStatusOf, type ChatStatusInput } from './chat-wake';

const SENT = '2026-11-30T10:00:00.000Z';
const BEFORE = '2026-11-30T09:00:00.000Z';
const AFTER = '2026-11-30T10:00:05.000Z';
const JOB = '01M6YSNJ0000000000000JOB01';

const input = (over: Partial<ChatStatusInput> = {}): ChatStatusInput => ({
  pending: 1,
  oldestPendingAt: SENT,
  lastJob: null,
  isRoleEnabled: true,
  runnerAvailability: 'ready',
  pausedBy: null,
  latestMessageId: '01M6YSNJ0000000000000CHAT1',
  now: '2026-11-30T10:01:05.000Z',
  ...over,
});

const job = (state: JobState, createdAt = AFTER, reason: string | null = null) => ({
  id: JOB,
  state,
  createdAt,
  reason,
  platform: 'linux' as const,
});

describe('chatStatusOf (ADR 0011 decision 4)', () => {
  it.each<[string, Partial<ChatStatusInput>, string]>([
    ['nothing waits and no job ever ran', { pending: 0, oldestPendingAt: null }, 'idle'],
    [
      'nothing waits after a finished job',
      { pending: 0, oldestPendingAt: null, lastJob: job('finished') },
      'idle',
    ],
    ['a queued job', { lastJob: job('queued') }, 'queued'],
    [
      'a job queued past the stall time with a runner ready',
      { lastJob: job('queued'), now: '2026-11-30T10:10:06.000Z' },
      'stalled',
    ],
    [
      'a job queued exactly at the stall time',
      { lastJob: job('queued'), now: '2026-11-30T10:10:05.000Z' },
      'queued',
    ],
    [
      'a job queued long while the runner is offline',
      { lastJob: job('queued'), now: '2026-11-30T12:00:00.000Z', runnerAvailability: 'offline' },
      'queued',
    ],
    ['a claimed job', { lastJob: job('claimed') }, 'running'],
    ['a running job', { lastJob: job('running') }, 'running'],
    [
      'a live job even with the PM switched off since',
      { lastJob: job('running'), isRoleEnabled: false },
      'running',
    ],
    ['messages wait and the PM is switched off', { isRoleEnabled: false }, 'role-disabled'],
    ['the job meant for these messages failed', { lastJob: job('failed') }, 'failed'],
    ['the job meant for these messages was lost', { lastJob: job('lost') }, 'failed'],
    ['the job meant for these messages was cancelled', { lastJob: job('cancelled') }, 'failed'],
    ['an older job failed before these messages', { lastJob: job('failed', BEFORE) }, 'stale'],
    ['the job finished without answering', { lastJob: job('finished') }, 'stale'],
    ['messages wait and no job ever ran', {}, 'stale'],
  ])('reads %s as %s', (_name, over, wake) => {
    expect(chatStatusOf(input(over)).wake).toBe(wake);
  });

  it('carries the job, the pending count and the newest message as read', () => {
    expect(chatStatusOf(input({ pending: 3, lastJob: job('queued') }))).toEqual({
      wake: 'queued',
      failure: null,
      refusedOn: null,
      pending: 3,
      job: { id: JOB, state: 'queued' },
      runnerAvailability: 'ready',
      pausedBy: null,
      latestMessageId: '01M6YSNJ0000000000000CHAT1',
    });
  });

  it('names the refusing computer’s system beside a launch refusal only (#1612)', () => {
    const refusedOn = (reason: string) =>
      chatStatusOf(input({ lastJob: job('failed', AFTER, reason) })).refusedOn;
    expect(refusedOn('repository-changed')).toBe('linux');
    expect(refusedOn('console-blocked')).toBeNull();
  });

  // #1616: the reason is the runner's text, so only a known one becomes the owner's words.
  it.each<[string, Partial<ChatStatusInput>, string | null]>([
    [
      'a turn the perimeter turned away',
      { lastJob: job('failed', AFTER, 'console-blocked') },
      'console-blocked',
    ],
    ['any other reason', { lastJob: job('failed', AFTER, '<b>exit</b>') }, null],
    ['no reason', { lastJob: job('failed') }, null],
    ['a turn before these messages', { lastJob: job('failed', BEFORE, 'console-blocked') }, null],
    [
      'an answered chat',
      { pending: 0, oldestPendingAt: null, lastJob: job('failed', AFTER, 'console-blocked') },
      null,
    ],
  ])('names why the turn failed: %s', (_name, over, failure) => {
    expect(chatStatusOf(input(over)).failure).toBe(failure);
  });

  it.each([
    ['01J0000000000000000000USER', 'owner'],
    ['access-owner', 'owner'],
    ['local-owner', 'owner'],
    ['system:budget', 'system:budget'],
    ['system:failure-streak', 'system:failure-streak'],
    ['system:something-new', 'other'],
    [null, null],
  ])('names the pauser %s as %s', (pausedBy, expected) => {
    expect(chatStatusOf(input({ pausedBy, runnerAvailability: 'team-paused' })).pausedBy).toBe(expected);
  });
});

describe('chatDedupeKeyOf', () => {
  it('gives one key per project, apart from the orchestrator’s', () => {
    expect(chatDedupeKeyOf('tc')).toBe('tc:chat');
  });
});
