import { decisionBindingOf, decisionRequestRefusal, isDecisionBindingRefusal } from './owner-decision';
import { checkCreateDecisionInput } from './tracker/inputs';

const REV = 'a'.repeat(64);

describe('decisionBindingOf (#1323)', () => {
  it('takes a revision, the choices and the confirmation', () => {
    expect(
      decisionBindingOf({
        revision: REV,
        choices: [
          { number: 1, letter: 'a' },
          { number: 2, letter: 'h' },
        ],
        confirmed: false,
      }),
    ).toEqual({
      revision: REV,
      choices: [
        { number: 1, letter: 'a' },
        { number: 2, letter: 'h' },
      ],
      confirmed: false,
    });
    expect(decisionBindingOf({ revision: REV, confirmed: true })).toEqual({ revision: REV, confirmed: true });
  });

  it.each([
    ['not an object', 'x', 'decision'],
    ['an unknown member', { revision: REV, confirmed: true, chosen: 'a' }, 'decision'],
    ['an upper-case revision', { revision: 'A'.repeat(64), confirmed: true }, 'decision.revision'],
    ['a short revision', { revision: 'a'.repeat(63), confirmed: true }, 'decision.revision'],
    ['no confirmation', { revision: REV }, 'decision.confirmed'],
    ['a confirmation as text', { revision: REV, confirmed: 'yes' }, 'decision.confirmed'],
    ['no choices in the list', { revision: REV, confirmed: true, choices: [] }, 'decision.choices'],
    [
      'a question chosen twice',
      {
        revision: REV,
        confirmed: true,
        choices: [
          { number: 1, letter: 'a' },
          { number: 1, letter: 'b' },
        ],
      },
      'decision.choices',
    ],
    [
      'a letter past h',
      { revision: REV, confirmed: true, choices: [{ number: 1, letter: 'i' }] },
      'decision.choices',
    ],
    [
      'question 0',
      { revision: REV, confirmed: true, choices: [{ number: 0, letter: 'a' }] },
      'decision.choices',
    ],
    [
      'question 21',
      { revision: REV, confirmed: true, choices: [{ number: 21, letter: 'a' }] },
      'decision.choices',
    ],
    [
      'an extra member in a choice',
      { revision: REV, confirmed: true, choices: [{ number: 1, letter: 'a', text: 'x' }] },
      'decision.choices',
    ],
  ])('refuses %s (field %s)', (_name, value, field) => {
    const binding = decisionBindingOf(value);
    expect(isDecisionBindingRefusal(binding) && binding.field).toBe(field);
  });
});

describe('decisionRequestRefusal (#1323)', () => {
  const choices = [{ number: 1, letter: 'b' }];

  it('takes an approve with choices and a reject with the revision only', () => {
    expect(decisionRequestRefusal('approve', '', { revision: REV, choices, confirmed: false })).toBeNull();
    expect(decisionRequestRefusal('reject', 'not now', { revision: REV, confirmed: false })).toBeNull();
  });

  it.each([
    [
      'choices on a reject',
      'reject',
      'why',
      { revision: REV, choices, confirmed: false },
      'decision.choices',
    ],
    ['an approve without choices', 'approve', '', { revision: REV, confirmed: false }, 'decision.choices'],
    ['words in text next to choices', 'approve', 'so', { revision: REV, choices, confirmed: false }, 'text'],
  ])('refuses %s', (_name, command, text, binding, field) => {
    expect(decisionRequestRefusal(command, text, binding)?.field).toBe(field);
  });

  it('admits words in text next to choices where text is where the words go', () => {
    expect(
      decisionRequestRefusal('approve', 'so', { revision: REV, choices, confirmed: false }, 'text'),
    ).toBeNull();
  });
});

describe('checkCreateDecisionInput with a decision (#1323)', () => {
  it('keeps the binding', () => {
    expect(
      checkCreateDecisionInput({
        command: 'approve',
        via: 'push',
        decision: { revision: REV, choices: [{ number: 1, letter: 'a' }], confirmed: true },
      }),
    ).toEqual({
      ok: true,
      value: {
        command: 'approve',
        text: '',
        askId: null,
        reversesCommentId: null,
        via: 'push',
        decision: { revision: REV, choices: [{ number: 1, letter: 'a' }], confirmed: true },
      },
    });
  });

  it.each([
    [{ command: 'approve', via: 'web', decision: { revision: 'x', confirmed: true } }, 'decision.revision'],
    [
      {
        command: 'reject',
        text: 'no',
        via: 'web',
        decision: { revision: REV, confirmed: true, choices: [{ number: 1, letter: 'a' }] },
      },
      'decision.choices',
    ],
  ])('refuses %j naming %s', (body, field) => {
    expect(checkCreateDecisionInput(body)).toMatchObject({ ok: false, field });
  });

  it('keeps the owner’s words in text next to choices: the tracker decision has no other field for them', () => {
    expect(
      checkCreateDecisionInput({
        command: 'approve',
        text: 'Давайте сначала без approver',
        via: 'web',
        decision: { revision: REV, confirmed: false, choices: [{ number: 1, letter: 'a' }] },
      }),
    ).toMatchObject({ ok: true, value: { text: 'Давайте сначала без approver' } });
  });
});
