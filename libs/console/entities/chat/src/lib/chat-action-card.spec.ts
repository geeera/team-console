import { LiveAnnouncer } from '@angular/cdk/a11y';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { ChatActionDto, ChatActionViewState, ChatTeamPauser } from '@shared/contracts';
import { CHAT_CARD_TAP_GUARD_MS, ChatActionCard } from './chat-action-card';
import type { ChatFailure } from './chat-failure';
import type { ChatActionTap } from './chat.store';
import { chatActionFixture, chatDecisionCardFixture, chatDecisionFixture } from './chat.fixture';

@Component({
  imports: [ChatActionCard],
  template: `
    <tc-chat-action-card
      [action]="action()"
      [state]="state()"
      slug="team-console"
      [canAct]="canAct()"
      [tap]="tap()"
      [failure]="failure()"
      [hasChip]="hasChip()"
      [offersField]="offersField()"
      [rearm]="rearm()"
      [livePause]="livePause()"
      [held]="held()"
      (answer)="answers.push($event)"
      (undo)="undos = undos + 1"
      (useField)="fieldAsks = fieldAsks + 1"
    />
  `,
})
class Host {
  readonly action = signal<ChatActionDto>(chatActionFixture());
  readonly state = signal<ChatActionViewState>('proposed');
  readonly canAct = signal(true);
  readonly tap = signal<ChatActionTap | null>(null);
  readonly failure = signal<ChatFailure | null>(null);
  readonly hasChip = signal(false);
  readonly offersField = signal(false);
  readonly rearm = signal(0);
  readonly livePause = signal<ChatTeamPauser | null>(null);
  readonly held = signal(false);
  undos = 0;
  readonly answers: ChatActionTap[] = [];
  fieldAsks = 0;
}

const failure = (kind: ChatFailure['kind']): ChatFailure => ({
  kind,
  slug: null,
  field: null,
  retryAfterSeconds: null,
});

describe('ChatActionCard', () => {
  let announced: string[];

  async function render(change: (host: Host) => void = () => undefined) {
    announced = [];
    TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        provideConsoleI18n(),
        provideRouter([]),
        {
          provide: LiveAnnouncer,
          useValue: { announce: (text: string) => Promise.resolve(void announced.push(text)) },
        },
      ],
    });
    const fixture = TestBed.createComponent(Host);
    change(fixture.componentInstance);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const q = (id: string) => root.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return { fixture, host: fixture.componentInstance, root, q };
  }

  /** Waits out the card's tap guard, as a hand that has seen the card would. */
  async function armed(fixture: { detectChanges: () => void }): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, CHAT_CARD_TAP_GUARD_MS + 20));
    fixture.detectChanges();
  }

  it('names the team’s own stop on an open resume card, and announces the receipt with what it lifted', async () => {
    const resume = chatActionFixture({
      kind: 'team.resume',
      target: {},
      text: null,
    });
    const { fixture, host, q } = await render((h) => {
      h.action.set(resume);
      h.livePause.set('system:failure-streak');
    });
    expect(q('chat-action-lifted')?.textContent?.trim()).toBe(
      'Команда остановилась сама после 3 неудачных запусков подряд.',
    );
    host.action.set({ ...resume, state: 'executed', liftedPause: 'failure-streak' });
    host.state.set('executed');
    host.livePause.set(null);
    fixture.detectChanges();
    const lifted =
      'Команда снова работает. До этого она остановилась сама после 3 неудачных запусков подряд.';
    expect(q('chat-action-lifted')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(lifted);
    expect(announced.at(-1)).toContain(lifted);
  });

  it('names the action, lists every field and offers a yes that names it, and a no', async () => {
    const { q, root } = await render();
    expect(q('chat-action')?.getAttribute('role')).toBe('group');
    expect(q('chat-action')?.getAttribute('aria-labelledby')).toBe(q('chat-action-title')?.id);
    expect(q('chat-action-state')?.textContent?.trim()).toBe('Предложение PM');
    expect(q('chat-action-title')?.textContent?.trim()).toBe('Создать задачу');
    const fields = [...root.querySelectorAll('dt')].map((dt) => dt.textContent?.trim());
    expect(fields).toEqual(['Заголовок', 'Тип', 'Важность', 'Описание']);
    expect(root.querySelector('dl')?.textContent).toContain('Функция');
    expect(root.querySelector('dl')?.textContent).toContain('Средняя');
    expect(q('chat-action-yes')?.textContent?.trim()).toBe('Да, создать задачу');
    expect(q('chat-action-no')?.textContent?.trim()).toBe('Нет, не надо');
    expect(q('chat-action-link')).toBeNull();
  });

  it('says that the PM saw attached files, shows all of its text and ties the line to the yes', async () => {
    const body = Array.from({ length: 40 }, (_, index) => `Line ${String(index)} of the note.`).join('\n');
    const { host, fixture, q, root } = await render((h) =>
      h.action.set(
        chatActionFixture({ fromFiles: true, confirmWith: 'tap', text: { title: 'Export', body } }),
      ),
    );
    const line = q('chat-action-files');
    expect(line?.textContent?.trim()).toBe(
      'Текст написал PM, и в нём может быть содержимое вложенного файла. Прочитайте его целиком перед подтверждением.',
    );
    expect(q('chat-action-yes')?.getAttribute('aria-describedby')).toBe(line?.id);
    expect(q('chat-action-unfold')).toBeNull();
    expect(root.querySelector('.action__text--folded')).toBeNull();
    expect(root.textContent).toContain('Line 39 of the note.');

    host.action.set(chatActionFixture({ text: { title: 'Export', body } }));
    fixture.detectChanges();
    expect(q('chat-action-files')).toBeNull();
    expect(q('chat-action-unfold')).not.toBeNull();
    expect(q('chat-action-yes')?.hasAttribute('aria-describedby')).toBe(false);
  });

  it('says it on a card without the PM’s words too, and no longer once the card is closed', async () => {
    const plan = chatActionFixture({
      kind: 'item.plan',
      target: { item: 12 },
      link: { itemKey: 'TC-12' },
      text: null,
      change: { sprint: 4 },
      fromFiles: true,
      confirmWith: 'tap',
    });
    const { host, fixture, q } = await render((h) => h.action.set(plan));
    expect(q('chat-action-files')?.textContent?.trim()).toBe(
      'PM предложил это, когда видел вложенные файлы. Проверьте, что вы хотите именно этого.',
    );
    host.state.set('dismissed');
    fixture.detectChanges();
    expect(q('chat-action-files')).toBeNull();
  });

  it('shows the PM’s text as plain text, a planted tag or markdown included, with dir="auto"', async () => {
    const planted = '<img src=x onerror="window.__pwned=1"> **bold** [x](javascript:alert(1))';
    const { root } = await render((host) =>
      host.action.set(chatActionFixture({ text: { title: planted, body: '# not a heading' } })),
    );
    const texts = [...root.querySelectorAll<HTMLElement>('[data-testid="chat-action-text"]')];
    expect(texts.map((text) => text.textContent)).toEqual([planted, '# not a heading']);
    expect(texts.every((text) => text.getAttribute('dir') === 'auto')).toBe(true);
    expect(
      root.querySelector('[data-testid="chat-action"] img, [data-testid="chat-action"] strong, h1'),
    ).toBeNull();
  });

  it.each([
    [281, 'Показать весь текст · 281 знак'],
    [282, 'Показать весь текст · 282 знака'],
    [285, 'Показать весь текст · 285 знаков'],
  ])('counts the folded text’s characters in the right form: %i (#1590)', async (length, label) => {
    const { q } = await render((host) =>
      host.action.set(chatActionFixture({ text: { title: 'T', body: 'x'.repeat(length) } })),
    );
    expect(q('chat-action-unfold')?.textContent?.trim()).toBe(label);
  });

  it('folds a long text with a control that says how long it is, and unfolds it', async () => {
    const long = 'x'.repeat(400);
    const { q, fixture } = await render((host) =>
      host.action.set(chatActionFixture({ text: { title: 'T', body: long } })),
    );
    const unfold = q('chat-action-unfold') as HTMLButtonElement;
    expect(unfold.textContent?.trim()).toBe('Показать весь текст · 400 знаков');
    expect(unfold.getAttribute('aria-expanded')).toBe('false');
    const body = document.getElementById(unfold.getAttribute('aria-controls') ?? '');
    expect(body?.classList).toContain('action__text--folded');
    expect(body?.textContent).toBe(long);
    unfold.click();
    fixture.detectChanges();
    expect(unfold.getAttribute('aria-expanded')).toBe('true');
    expect(body?.classList).not.toContain('action__text--folded');
  });

  describe('the tap guard (#1590)', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** A finger tap: a primary touch pointer goes down, then a click with a click count. */
    function pointerTap(element: HTMLElement | null): void {
      const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
      Object.defineProperties(down, { pointerType: { value: 'touch' }, isPrimary: { value: true } });
      element?.dispatchEvent(down);
      element?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    }

    /** Enter or Space on a focused button, or a screen reader's click: no pointer and no click count. */
    function keyActivate(element: HTMLElement | null): void {
      element?.focus();
      element?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 }));
    }

    it('ignores a pointer tap until the card has held still, the buttons focusable throughout', async () => {
      const { q, host, fixture, root } = await render();
      const card = root.querySelector('tc-chat-action-card');
      expect(card?.getAttribute('data-armed')).toBe('false');
      const yes = q('chat-action-yes') as HTMLButtonElement;
      expect(yes.disabled).toBe(false);
      expect(yes.getAttribute('aria-disabled')).toBeNull();
      pointerTap(yes);
      expect(host.answers).toEqual([]);

      vi.advanceTimersByTime(CHAT_CARD_TAP_GUARD_MS);
      fixture.detectChanges();
      expect(card?.getAttribute('data-armed')).toBe('true');
      pointerTap(q('chat-action-no'));
      expect(host.answers).toEqual(['dismiss']);
    });

    it('puts one «Отменить» in place of the answers while a decision is held, out of a double tap’s reach', async () => {
      const { q, host, fixture, root } = await render((h) => {
        h.action.set(chatDecisionFixture());
      });
      document.body.append(root);
      vi.advanceTimersByTime(CHAT_CARD_TAP_GUARD_MS);
      q('chat-action-yes')?.focus();
      host.held.set(true);
      fixture.detectChanges();
      expect(q('chat-action-yes')).toBeNull();
      expect(q('chat-action-no')).toBeNull();
      const undo = q('chat-action-undo');
      expect(document.activeElement).toBe(undo);
      expect(q('chat-action-status')?.textContent).toContain('через 10 секунд');
      expect(announced.at(-1)).toContain('через 10 секунд');

      pointerTap(undo);
      expect(host.undos).toBe(0);
      vi.advanceTimersByTime(CHAT_CARD_TAP_GUARD_MS);
      pointerTap(undo);
      expect(host.undos).toBe(1);

      host.held.set(false);
      fixture.detectChanges();
      expect(document.activeElement).toBe(q('chat-action-yes'));
      expect(announced.at(-1)).toContain('ничего не отправлено');
      root.remove();
    });

    it('does not say a held decision was taken back when it was sent', async () => {
      const { host, fixture } = await render((h) => {
        h.action.set(chatDecisionFixture());
        h.held.set(true);
      });
      host.held.set(false);
      host.tap.set('confirm');
      fixture.detectChanges();
      expect(announced.join(' ')).not.toContain('ничего не отправлено');
    });

    it('brings the reason of a failed answer into view, and only of an answer given here', async () => {
      const scrolled = vi.fn();
      Element.prototype.scrollIntoView = scrolled;
      const { q, host, fixture } = await render((h) => h.failure.set(failure('offline')));
      expect(scrolled).not.toHaveBeenCalled();
      host.failure.set(null);
      fixture.detectChanges();
      keyActivate(q('chat-action-yes'));
      host.failure.set(failure('offline'));
      fixture.detectChanges();
      expect(scrolled).toHaveBeenCalledOnce();
      expect(scrolled.mock.contexts[0]).toBe(q('chat-action-error'));
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });

    it('takes a keyboard or screen-reader activation inside the guard time', async () => {
      const { q, host, root } = await render();
      expect(root.querySelector('tc-chat-action-card')?.getAttribute('data-armed')).toBe('false');
      keyActivate(q('chat-action-yes'));
      expect(host.answers).toEqual(['confirm']);
    });

    it('takes a pointer tap on a button that had focus before the card last moved', async () => {
      const { q, host, fixture } = await render();
      vi.advanceTimersByTime(CHAT_CARD_TAP_GUARD_MS);
      const no = q('chat-action-no');
      no?.focus();
      host.rearm.set(1);
      fixture.detectChanges();
      pointerTap(no);
      expect(host.answers).toEqual(['dismiss']);
    });

    it('holds back a pointer tap on a button focused only since the card appeared or moved', async () => {
      const { q, host } = await render();
      const no = q('chat-action-no');
      no?.focus();
      pointerTap(no);
      expect(host.answers).toEqual([]);
    });

    it('holds back every pointer tap inside the guard, a fast double tap included', async () => {
      const { q, host } = await render();
      pointerTap(q('chat-action-yes'));
      pointerTap(q('chat-action-yes'));
      pointerTap(q('chat-action-no'));
      expect(host.answers).toEqual([]);
    });

    it('holds back a press that went down inside the guard and lifted after it', async () => {
      const { q, host, fixture } = await render();
      const yes = q('chat-action-yes');
      const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
      Object.defineProperties(down, { pointerType: { value: 'touch' }, isPrimary: { value: true } });
      yes?.dispatchEvent(down);
      vi.advanceTimersByTime(CHAT_CARD_TAP_GUARD_MS);
      fixture.detectChanges();
      yes?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
      expect(host.answers).toEqual([]);
      pointerTap(yes);
      expect(host.answers).toEqual(['confirm']);
    });

    it('takes a click with no click count even right after a held-back pointer', async () => {
      const { q, host } = await render();
      pointerTap(q('chat-action-yes'));
      keyActivate(q('chat-action-yes'));
      expect(host.answers).toEqual(['confirm']);
    });

    it('starts the guard again when the thread scrolls by itself', async () => {
      const { q, host, fixture } = await render();
      vi.advanceTimersByTime(CHAT_CARD_TAP_GUARD_MS);
      host.rearm.set(1);
      fixture.detectChanges();
      vi.advanceTimersByTime(CHAT_CARD_TAP_GUARD_MS - 1);
      fixture.detectChanges();
      pointerTap(q('chat-action-yes'));
      expect(host.answers).toEqual([]);
      vi.advanceTimersByTime(1);
      fixture.detectChanges();
      pointerTap(q('chat-action-yes'));
      expect(host.answers).toEqual(['confirm']);
    });
  });

  it('answers once while a tap is on its way, keeping both buttons focusable', async () => {
    const { q, host, fixture } = await render();
    await armed(fixture);
    q('chat-action-yes')?.click();
    expect(host.answers).toEqual(['confirm']);
    host.tap.set('confirm');
    fixture.detectChanges();
    const yes = q('chat-action-yes') as HTMLButtonElement;
    expect(yes.getAttribute('aria-disabled')).toBe('true');
    expect(yes.disabled).toBe(false);
    q('chat-action-no')?.click();
    expect(host.answers).toEqual(['confirm']);
  });

  it('shows no buttons to a member, and no yes on a card only the console confirms', async () => {
    const member = await render((host) => host.canAct.set(false));
    expect(member.q('chat-action-yes')).toBeNull();
    expect(member.q('chat-action-no')).toBeNull();
    expect(member.q('chat-action-status')?.textContent?.trim()).toBe('Ждёт подтверждения владельца.');
    TestBed.resetTestingModule();

    const consoleOnly = await render((host) =>
      host.action.set(chatActionFixture({ kind: 'item.close', confirmWith: 'console', target: { item: 3 } })),
    );
    expect(consoleOnly.q('chat-action-yes')).toBeNull();
    expect(consoleOnly.q('chat-action-no')).not.toBeNull();
    expect(consoleOnly.q('chat-action-title')?.textContent?.trim()).toBe('Действие «item.close»');
  });

  it('takes focus as a whole card named by its title, not on a button, when the thread leads to it (#1618)', async () => {
    const { q, root, fixture } = await render();
    document.body.append(root);
    onTestFinished(() => root.remove());
    const card = fixture.debugElement.children[0]?.componentInstance as ChatActionCard;
    card.focus();
    const group = q('chat-action');
    expect(document.activeElement).toBe(group);
    expect(group?.getAttribute('role')).toBe('group');
    expect(group?.getAttribute('aria-labelledby')).toBe(q('chat-action-title')?.id);
    // Out of the Tab order: only the jump lands there.
    expect(group?.tabIndex).toBe(-1);
  });

  it('becomes a receipt with the task’s link once done, announces it once and moves focus to its state line', async () => {
    const { q, host, fixture } = await render();
    await armed(fixture);
    q('chat-action-yes')?.click();
    host.action.set(chatActionFixture({ state: 'executed', link: { itemKey: 'TC-14' } }));
    host.state.set('executed');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(q('chat-action-yes')).toBeNull();
    expect(q('chat-action-state')?.textContent?.trim()).toBe('Сделано');
    expect(q('chat-action-link')?.getAttribute('href')).toBe('/p/team-console/t/14');
    expect(q('chat-action-link')?.textContent?.trim()).toBe('TC-14');
    expect(announced).toEqual(['Создать задачу. Готово.']);
    expect(document.activeElement).toBe(q('chat-action-status'));
    fixture.detectChanges();
    expect(announced).toHaveLength(1);
  });

  it('keeps a finished card compact: its fields behind one control, the title, state, mark and link in view', async () => {
    const { q, fixture } = await render((host) => {
      host.action.set(chatActionFixture({ state: 'executed', link: { itemKey: 'TC-14' } }));
      host.state.set('executed');
    });
    expect(q('chat-action-fields')).toBeNull();
    expect(q('chat-action-title')?.textContent?.trim()).toBe('Создать задачу');
    expect(q('chat-action-link')?.textContent?.trim()).toBe('TC-14');
    expect(q('chat-action-mark')?.classList).toContain('action__mark--positive');
    const details = q('chat-action-details') as HTMLButtonElement;
    expect(details.textContent?.trim()).toBe('Подробности · 4 поля');
    expect(details.getAttribute('aria-expanded')).toBe('false');

    details.click();
    fixture.detectChanges();
    const fields = q('chat-action-fields');
    expect(fields).not.toBeNull();
    expect(details.getAttribute('aria-controls')).toBe(fields?.id);
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(details.textContent?.trim()).toBe('Скрыть подробности');
  });

  it('shows an open proposal’s fields with no details control and no mark', async () => {
    const { q } = await render();
    expect(q('chat-action-fields')).not.toBeNull();
    expect(q('chat-action-details')).toBeNull();
    expect(q('chat-action-mark')).toBeNull();
  });

  it.each([
    ['stale', 'Устарело'],
    ['dismissed', 'Отклонено'],
    ['expired', 'Истекло'],
  ] as const)('words the %s state and offers no answer', async (state, label) => {
    const { q } = await render((host) => {
      host.action.set(chatActionFixture({ state: state === 'expired' ? 'proposed' : state }));
      host.state.set(state);
    });
    expect(q('chat-action-state')?.textContent?.trim()).toBe(label);
    expect(q('chat-action-yes')).toBeNull();
    expect(q('chat-action-no')).toBeNull();
  });

  it('explains a refusal in the card, with Retry only where another tap can pass', async () => {
    const { q, host, fixture } = await render((host) => host.failure.set(failure('action-conflict')));
    expect(q('chat-action-error')?.textContent).toContain('Задачу в этот момент изменили');
    await armed(fixture);
    q('chat-action-retry')?.click();
    expect(host.answers).toEqual(['confirm']);

    // Refused as stale while the card still reads open: the reason shows, with no Retry.
    host.failure.set(failure('action-stale'));
    fixture.detectChanges();
    expect(q('chat-action-error')?.textContent).toContain('Ничего не сделано');
    expect(q('chat-action-retry')).toBeNull();

    // Once the card itself is stale, its state line alone says so.
    host.state.set('stale');
    fixture.detectChanges();
    expect(q('chat-action-error')).toBeNull();
    expect(q('chat-action-status')?.textContent).toContain('Ничего не сделано');
  });

  it.each([
    ['an unknown kind', chatActionFixture({ kind: 'decision.approve' })],
    [
      'an unknown change',
      chatActionFixture({ change: { kind: 'feature', label: 'urgent' } as ChatActionDto['change'] }),
    ],
    [
      'an unknown text member',
      chatActionFixture({ text: { title: 'Export', footnote: 'more' } as ChatActionDto['text'] }),
    ],
  ])('offers only «Нет» and asks to update the console for %s (#1590)', async (_, action) => {
    const { q } = await render((host) => host.action.set(action));
    expect(q('chat-action-yes')).toBeNull();
    expect(q('chat-action-no')).not.toBeNull();
    expect(q('chat-action-status')?.textContent).toContain('Обновите приложение');
  });

  it('promises an answer in the field only on the card the chip names, and marks that card (#1590)', async () => {
    const { q, host, fixture } = await render();
    expect(q('chat-action-status')?.textContent?.trim()).toBe('Пока вы не подтвердите, ничего не изменится.');
    expect(q('chat-action-chip-mark')).toBeNull();
    host.hasChip.set(true);
    fixture.detectChanges();
    expect(q('chat-action-status')?.textContent).toContain(
      'Ответ «да» в поле сообщения подтвердит эту карточку',
    );
    expect(q('chat-action-chip-mark')?.textContent).toContain('«да» в поле');
  });

  it('offers «Ответить «да» в поле сообщения» when the thread allows it, and says so once tapped (#1590)', async () => {
    const { q, host, fixture } = await render();
    expect(q('chat-action-use-field')).toBeNull();
    host.offersField.set(true);
    fixture.detectChanges();
    q('chat-action-use-field')?.click();
    expect(host.fieldAsks).toBe(1);
    // A member, or a card only the console confirms, never gets it.
    host.canAct.set(false);
    fixture.detectChanges();
    expect(q('chat-action-use-field')).toBeNull();
  });

  it('words an edit, a plan and a note with their item', async () => {
    const edit = await render((host) =>
      host.action.set(
        chatActionFixture({
          kind: 'item.plan',
          target: { item: 12 },
          link: { itemKey: 'TC-12' },
          text: null,
          change: { move: 'first' },
        }),
      ),
    );
    expect(edit.q('chat-action-title')?.textContent?.trim()).toBe('Перенести TC-12');
    expect(edit.q('chat-action-fields')?.textContent).toContain('В начало очереди');
    expect(edit.q('chat-action-yes')?.textContent?.trim()).toBe('Да, перенести TC-12');
    expect(edit.q('chat-action-link')?.getAttribute('href')).toBe('/p/team-console/t/12');
  });

  it('words a run card and links it to the run page, never to an item (#1553 slice 3)', async () => {
    const { q } = await render((host) =>
      host.action.set(
        chatActionFixture({ kind: 'team.pause', target: {}, change: {}, text: null, link: null }),
      ),
    );
    expect(q('chat-action-title')?.textContent?.trim()).toBe('Поставить команду на паузу');
    expect(q('chat-action-yes')?.textContent?.trim()).toBe('Да, поставить на паузу');
    expect(q('chat-action-run-link')?.getAttribute('href')).toBe('/p/team-console/run');
    expect(q('chat-action-run-link')?.textContent?.trim()).toBe('Запуск команды');
    expect(q('chat-action-link')).toBeNull();
  });

  it('gives an item card no run link', async () => {
    const { q } = await render();
    expect(q('chat-action-run-link')).toBeNull();
  });

  describe('a decision card (#1553 slice 4)', () => {
    const textOf = (element: HTMLElement | null) => element?.textContent?.replace(/\s+/g, ' ').trim();
    const rowsOf = (root: HTMLElement) =>
      [...root.querySelectorAll('.action__field')].map((row) => [
        textOf(row.querySelector('dt')),
        textOf(row.querySelector('p, dd')),
      ]);

    it('shows the whole task a plain approve releases, says what follows, and names the task on the button', async () => {
      const { root, q } = await render((h) => h.action.set(chatDecisionFixture()));
      expect(textOf(q('chat-action-title'))).toBe('Одобрить TC-12');
      expect(rowsOf(root)).toEqual([
        ['Задача', 'Export the board to CSV'],
        ['Полный текст задачи', 'As the owner I download the board as CSV.'],
      ]);
      expect(textOf(q('chat-action-effect'))).toContain('команда сможет взять задачу в работу');
      expect(textOf(q('chat-action-yes'))).toBe('Да, одобрить TC-12');
      expect(textOf(q('chat-action-no'))).toBe('Пока не решать');
      expect(q('chat-action-link')?.getAttribute('href')).toBe('/p/team-console/t/12');
    });

    it('says that a task has no text instead of leaving the row out', async () => {
      const { root } = await render((h) =>
        h.action.set(chatDecisionFixture({ decision: chatDecisionCardFixture({ itemBody: '' }) })),
      );
      expect(rowsOf(root).at(-1)).toEqual(['Полный текст задачи', 'Описания нет.']);
    });

    it('draws each question with the chosen answer, as plain text, and takes a tap-only card’s tap', async () => {
      const planted = '<img src=x onerror="window.__pwned=1"> **R2**';
      const { root, q, host, fixture } = await render((h) =>
        h.action.set(
          chatDecisionFixture({
            confirmWith: 'tap',
            change: { choices: [{ number: 1, letter: 'b' }] },
            decision: chatDecisionCardFixture({
              section: 'question',
              isPlainApprove: false,
              ask: 'Pick a storage',
              questions: [{ number: 1, text: 'Which storage?', chosen: { letter: 'b', text: planted } }],
            }),
          }),
        ),
      );
      expect(rowsOf(root).slice(1, 4)).toEqual([
        ['Вопрос к вам', 'Pick a storage'],
        ['Вопрос 1', 'Which storage?'],
        ['Ваш ответ на вопрос 1', `b) ${planted}`],
      ]);
      expect(root.querySelector('img, strong')).toBeNull();
      await armed(fixture);
      q('chat-action-yes')?.click();
      expect(host.answers).toEqual(['confirm']);
    });

    it('shows a reject’s reason and gives its receipt words that differ from a declined card', async () => {
      const reject = chatDecisionFixture({
        kind: 'decision.reject',
        decision: chatDecisionCardFixture({ isPlainApprove: false, reason: 'дорого', itemBody: null }),
      });
      const { fixture, host, root, q } = await render((h) => h.action.set(reject));
      expect(rowsOf(root).at(-1)).toEqual(['Причина — ваши слова', 'дорого']);
      host.action.set({ ...reject, state: 'executed', decision: null });
      host.state.set('executed');
      fixture.detectChanges();
      expect(textOf(q('chat-action-state'))).toBe('Задача отклонена');
      expect(textOf(q('chat-action-status'))).toBe('Решение записано в задаче.');
      expect(announced.at(-1)).toBe('Отклонить TC-12. Решение записано в задаче.');
      host.action.set({ ...reject, state: 'dismissed', decision: null });
      host.state.set('dismissed');
      fixture.detectChanges();
      expect(textOf(q('chat-action-state'))).toBe('Пока не решено');
      expect(textOf(q('chat-action-status'))).toBe('Вы пока не решили. Ничего не записано.');
    });

    it('names its own word for the message field, never «да»', async () => {
      const { fixture, host, q } = await render((h) => {
        h.action.set(chatDecisionFixture());
        h.offersField.set(true);
      });
      expect(textOf(q('chat-action-use-field'))).toBe('Ответить «одобряю TC-12» в поле сообщения');
      host.offersField.set(false);
      host.hasChip.set(true);
      fixture.detectChanges();
      expect(textOf(q('chat-action-chip-mark'))).toBe('· «одобряю TC-12» в поле');
      expect(textOf(q('chat-action-status'))).toContain('Ответ «одобряю TC-12» в поле сообщения');
    });

    it.each([
      ['its task moved', { decision: null, confirmWith: null }, null, 'задача изменилась'],
      ['the console alone decides', { confirmWith: 'console' }, null, 'только в консоли'],
      ['the Worker just said so', {}, 'decision-console-only', 'только в консоли'],
      [
        'it says more than this console knows',
        { decision: { ...chatDecisionCardFixture(), cost: '$5' } },
        null,
        'не может показать полностью',
      ],
    ] as const)('offers no yes when %s, and says why once', async (_, change, refused, words) => {
      const { q } = await render((h) => {
        h.action.set(chatDecisionFixture(change));
        h.failure.set(refused === null ? null : failure(refused));
        h.offersField.set(true);
      });
      expect(q('chat-action-yes')).toBeNull();
      expect(q('chat-action-use-field')).toBeNull();
      expect(q('chat-action-no')).not.toBeNull();
      expect(q('chat-action-error')).toBeNull();
      expect(textOf(q('chat-action-status'))).toContain(words);
    });

    it('says that a task decided elsewhere got no second decision', async () => {
      const { q } = await render((h) => {
        h.action.set(chatDecisionFixture({ state: 'stale', decision: null, confirmWith: null }));
        h.state.set('stale');
        h.failure.set(failure('action-stale'));
      });
      expect(textOf(q('chat-action-status'))).toContain('решение уже принято');
      expect(q('chat-action-error')).toBeNull();
    });
  });
});
