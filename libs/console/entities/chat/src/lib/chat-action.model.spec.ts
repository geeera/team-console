import {
  chatActionChipOf,
  chatActionFieldsOf,
  chatActionItemNumberOf,
  chatActionStateAt,
  chatActionTitleOf,
  chatActionYesOf,
  chatDecisionEffectOf,
  chatDecisionWordCopyOf,
  chatResumeLinesOf,
  isChatRunCard,
  isLongChatActionText,
  chatActionChipSubjectOf,
  CHAT_CHIP_SUBJECT_CHARS,
  earliestChatActionOf,
  newestOpenProposalOf,
  nextChatActionExpiryOf,
  withChatActions,
} from './chat-action.model';
import {
  CHAT_FIXTURE_IDS,
  chatActionFixture,
  chatDecisionCardFixture,
  chatDecisionFixture,
  ownerMessageFixture,
  pmMessageFixture,
} from './chat.fixture';

const BEFORE = Date.parse('2026-11-30T11:00:00.000Z');
const AFTER = Date.parse('2026-11-30T11:12:00.000Z');

describe('chat action cards, pure parts', () => {
  it('turns an open proposal expired at its expiresAt, or when the Worker said so, and leaves ended ones alone', () => {
    const action = chatActionFixture();
    expect(chatActionStateAt(action, BEFORE)).toBe('proposed');
    expect(chatActionStateAt(action, AFTER)).toBe('expired');
    expect(chatActionStateAt(action, BEFORE, new Set([action.id]))).toBe('expired');
    expect(chatActionStateAt(chatActionFixture({ state: 'executed' }), AFTER)).toBe('executed');
  });

  it('finds the newest open card on screen, whatever its confirm path', () => {
    const older = pmMessageFixture({ action: chatActionFixture() });
    const newer = pmMessageFixture({
      id: CHAT_FIXTURE_IDS.fourth,
      action: chatActionFixture({
        id: CHAT_FIXTURE_IDS.otherAction,
        messageId: CHAT_FIXTURE_IDS.fourth,
        kind: 'item.close',
        confirmWith: 'console',
        expiresAt: '2026-11-30T11:30:00.000Z',
      }),
    });
    const messages = [ownerMessageFixture(), older, newer];
    expect(newestOpenProposalOf(messages, BEFORE)?.id).toBe(CHAT_FIXTURE_IDS.otherAction);
    expect(newestOpenProposalOf([ownerMessageFixture(), older], AFTER)).toBeNull();
    expect(nextChatActionExpiryOf(messages, BEFORE, new Set())).toBe(AFTER);
    expect(nextChatActionExpiryOf(messages, AFTER, new Set())).toBe(Date.parse('2026-11-30T11:30:00.000Z'));
  });

  it('puts a changed card on its message, never an older read over a newer one', () => {
    const held = [ownerMessageFixture(), pmMessageFixture({ action: chatActionFixture() })];
    const executed = chatActionFixture({ state: 'executed', changedAt: '2026-11-30T10:50:00.000Z' });
    const next = withChatActions(held, [executed]);
    expect(next[1]?.action?.state).toBe('executed');
    expect(withChatActions(next, [chatActionFixture()])).toBe(next);
    // A card whose message is not on screen waits for it.
    const elsewhere = chatActionFixture({ messageId: CHAT_FIXTURE_IDS.fourth });
    expect(withChatActions(held, [elsewhere])).toBe(held);
    expect(earliestChatActionOf(next)).toBe('2026-11-30T10:42:00.000Z');
    expect(earliestChatActionOf([ownerMessageFixture()])).toBeNull();
  });

  it('reads the item from the target, else from the key of the item the action made', () => {
    expect(chatActionItemNumberOf(chatActionFixture({ target: { item: 12 } }))).toBe(12);
    expect(chatActionItemNumberOf(chatActionFixture({ link: { itemKey: 'TC-14' } }))).toBe(14);
    expect(chatActionItemNumberOf(chatActionFixture())).toBeNull();
  });

  it('lists every member a new task gets, the PM text as text and the rest as copy', () => {
    expect(chatActionFieldsOf(chatActionFixture())).toEqual([
      { label: 'chat.action.field.title', text: 'Export the board to CSV' },
      { label: 'chat.action.field.kind', copy: { key: 'board.kind.feature' } },
      { label: 'chat.action.field.severity', copy: { key: 'chat.action.severity.medium' } },
      { label: 'chat.action.field.body', text: 'As the owner I download the board as CSV.' },
    ]);
  });

  it('words an edit as new values, a plan by its sprint or queue move, and a note by its text', () => {
    const edit = chatActionFixture({
      kind: 'item.edit',
      target: { item: 12 },
      link: { itemKey: 'TC-12' },
      text: { title: 'Export' },
      change: { severity: null },
    });
    expect(chatActionFieldsOf(edit)).toEqual([
      { label: 'chat.action.field.newTitle', text: 'Export' },
      { label: 'chat.action.field.newSeverity', copy: { key: 'chat.action.severityNone' } },
    ]);
    const plan = (change: object) =>
      chatActionFieldsOf(chatActionFixture({ kind: 'item.plan', target: { item: 12 }, text: null, change }));
    expect(plan({ sprint: 3 })).toEqual([
      { label: 'chat.action.field.sprint', copy: { key: 'chat.action.sprintN', params: { n: 3 } } },
    ]);
    expect(plan({ sprint: null })).toEqual([
      { label: 'chat.action.field.sprint', copy: { key: 'chat.action.sprintNone' } },
    ]);
    expect(plan({ move: 'first' })).toEqual([
      { label: 'chat.action.field.queue', copy: { key: 'chat.action.move.first' } },
    ]);
    const note = chatActionFixture({
      kind: 'comment.note',
      target: { item: 12 },
      text: { body: 'n' },
      change: {},
    });
    expect(chatActionFieldsOf(note)).toEqual([{ label: 'chat.action.field.note', text: 'n' }]);
  });

  it('names the action in the title, the yes button and the chip, and an unknown kind by its name', () => {
    const edit = chatActionFixture({ kind: 'item.edit', target: { item: 12 }, link: { itemKey: 'TC-12' } });
    expect(chatActionTitleOf(edit)).toEqual({ key: 'chat.action.title.edit', params: { key: 'TC-12' } });
    expect(chatActionYesOf(chatActionFixture())).toEqual({
      key: 'chat.action.yes.create',
      params: { key: '' },
    });
    expect(chatActionChipOf(edit)).toEqual({ key: 'chat.chip.do.edit', params: { key: 'TC-12' } });
    expect(chatActionTitleOf(chatActionFixture({ kind: 'run.cancel' }))).toEqual({
      key: 'chat.action.title.unknown',
      params: { kind: 'run.cancel' },
    });
    // #1553 slice 3: the run and team kinds have their own words and link to the run page.
    expect(chatActionTitleOf(chatActionFixture({ kind: 'run.start' })).key).toBe('chat.action.title.start');
    expect(chatActionChipOf(chatActionFixture({ kind: 'team.resume' })).key).toBe('chat.chip.do.resume');
    expect(isChatRunCard(chatActionFixture({ kind: 'run.stop' }))).toBe(true);
    expect(isChatRunCard(chatActionFixture())).toBe(false);
  });

  it('folds a PM text that is long by characters or by lines', () => {
    expect(isLongChatActionText('short')).toBe(false);
    expect(isLongChatActionText('x'.repeat(281))).toBe(true);
    expect(isLongChatActionText('a\nb\nc\nd\ne\nf\ng')).toBe(true);
  });
});

describe('chatActionChipSubjectOf (#1590)', () => {
  it('quotes the PM’s title folded to one line, without invisible characters, cut with «…»', () => {
    expect(
      chatActionChipSubjectOf(chatActionFixture({ text: { title: ' Export\n the\u200b board ' } })),
    ).toBe('Export the board');
    const long = 'a'.repeat(CHAT_CHIP_SUBJECT_CHARS + 10);
    expect(chatActionChipSubjectOf(chatActionFixture({ text: { title: long } }))).toBe(
      `${'a'.repeat(CHAT_CHIP_SUBJECT_CHARS)}…`,
    );
    expect(chatActionChipSubjectOf(chatActionFixture({ text: null }))).toBeNull();
    expect(chatActionChipSubjectOf(chatActionFixture({ text: { body: 'only a body' } }))).toBeNull();
  });
});

describe('chatResumeLinesOf (#1553 slice 3)', () => {
  const resume = (overrides: Parameters<typeof chatActionFixture>[0] = {}) =>
    chatActionFixture({
      kind: 'team.resume',
      target: {},
      text: null,
      ...overrides,
    });

  it('names the team’s own stop on an open card before the owner answers, from the live pause', () => {
    expect(chatResumeLinesOf(resume(), 'proposed', 'system:failure-streak')).toEqual([
      { key: 'chat.action.lifted.before', params: { n: 3 } },
    ]);
    expect(chatResumeLinesOf(resume(), 'proposed', 'owner')).toEqual([]);
  });

  it('words the receipt from what the action itself lifted, never from the live status', () => {
    const lifted = resume({ state: 'executed', liftedPause: 'failure-streak' });
    expect(chatResumeLinesOf(lifted, 'executed', null)).toEqual([
      { key: 'chat.action.lifted.works' },
      { key: 'chat.action.lifted.streak', params: { n: 3 } },
    ]);
    expect(
      chatResumeLinesOf(resume({ state: 'executed', liftedPause: 'owner' }), 'executed', 'system:budget'),
    ).toEqual([{ key: 'chat.action.lifted.works' }]);
  });

  it('says the pause is lifted, not that the team works, on a stopped account', () => {
    const lifted = resume({
      state: 'executed',
      liftedPause: 'failure-streak',
      liftedWhileAccountStopped: true,
    });
    expect(chatResumeLinesOf(lifted, 'executed', null)).toEqual([
      { key: 'chat.action.lifted.accountStopped' },
      { key: 'chat.action.lifted.streakTeam', params: { n: 3 } },
    ]);
  });

  it('says nothing for another kind, or a receipt from a Worker that stored no lift', () => {
    expect(
      chatResumeLinesOf(chatActionFixture({ kind: 'team.pause' }), 'proposed', 'system:failure-streak'),
    ).toEqual([]);
    expect(chatResumeLinesOf(resume({ state: 'executed' }), 'executed', 'system:failure-streak')).toEqual([]);
  });

  it('says what a decision leads to: only a plain approve releases the task (#1553 slice 4)', () => {
    expect(chatDecisionEffectOf(chatDecisionFixture())?.key).toBe('chat.action.decision.effect.release');
    const answered = chatDecisionFixture({ decision: chatDecisionCardFixture({ isPlainApprove: false }) });
    expect(chatDecisionEffectOf(answered)?.key).toBe('chat.action.decision.effect.approve');
    expect(chatDecisionEffectOf(chatDecisionFixture({ decision: null }))).toBeNull();
    expect(chatDecisionEffectOf(chatActionFixture())).toBeNull();
  });

  it('quotes a decision’s task in the chip, and names a word for a decision only', () => {
    expect(chatActionChipSubjectOf(chatDecisionFixture())).toBe('Export the board to CSV');
    expect(chatDecisionWordCopyOf(chatDecisionFixture({ kind: 'decision.done' }))).toEqual({
      key: 'chat.action.decision.word.done',
      params: { key: 'TC-12' },
    });
    expect(chatDecisionWordCopyOf(chatActionFixture())).toBeNull();
  });

  it('draws no field of a decision card that is no longer open', () => {
    expect(chatActionFieldsOf(chatDecisionFixture({ state: 'executed', decision: null }))).toEqual([]);
  });
});
