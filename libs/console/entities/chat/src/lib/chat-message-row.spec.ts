import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n } from '@console/shared/i18n';
import type { ChatCommandRefusedDto, ChatRunKind } from '@shared/contracts';
import { ChatMessageRow, type ChatMessageView, type ChatSendState } from './chat-message-row';
import { ownerMessageFixture, pmMessageFixture } from './chat.fixture';

@Component({
  imports: [ChatMessageRow],
  template: `<tc-chat-message
    [message]="message()"
    [state]="state()"
    [commandRefused]="refused()"
    [commandWithFiles]="withFiles()"
    (retry)="retried = retried + 1"
    ><i data-testid="projected">card</i></tc-chat-message
  >`,
})
class Host {
  readonly message = signal<ChatMessageView>(pmMessageFixture());
  readonly state = signal<ChatSendState>('sent');
  readonly refused = signal<ChatCommandRefusedDto | null>(null);
  readonly withFiles = signal<ChatRunKind | null>(null);
  retried = 0;
}

describe('ChatMessageRow', () => {
  async function render(change: (host: Host) => void = () => undefined) {
    TestBed.configureTestingModule({ imports: [Host], providers: [provideConsoleI18n()] });
    const fixture = TestBed.createComponent(Host);
    change(fixture.componentInstance);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, root: fixture.nativeElement as HTMLElement };
  }

  it('renders the PM reply as sanitised markdown, plain on the page with the name and the time (#1643)', async () => {
    const { root } = await render((host) =>
      host.message.set(
        pmMessageFixture({
          body: '**Done.** <img src=x onerror="window.__pwned=1"> [ok](javascript:alert(1))',
        }),
      ),
    );
    const row = root.querySelector('tc-chat-message') as HTMLElement;
    expect(row.getAttribute('data-author')).toBe('pm');
    // No avatar, no bubble: the words stand on the page under the name line.
    expect(row.querySelector('.chat-msg__avatar, .chat-msg__bubble')).toBeNull();
    expect(row.querySelector('.chat-msg__meta b')?.textContent).toBe('PM');
    const body = row.querySelector('[data-testid="chat-body"]') as HTMLElement;
    expect(body.querySelector('tc-markdown .tc-markdown--reply')).not.toBeNull();
    expect(body.querySelector('strong')?.textContent).toBe('Done.');
    expect(body.querySelector('img')).toBeNull();
    expect(body.querySelector('a[href^="javascript"]')).toBeNull();
    expect(body.innerHTML).not.toContain('onerror');
  });

  it('renders the owner message as plain text with its direction left to the text, marked as sent', async () => {
    const { root } = await render((host) =>
      host.message.set(ownerMessageFixture({ body: '<b>not bold</b> & plain' })),
    );
    const row = root.querySelector('tc-chat-message') as HTMLElement;
    expect(row.getAttribute('data-author')).toBe('owner');
    expect(row.getAttribute('data-state')).toBe('sent');
    const body = row.querySelector('[data-testid="chat-body"]') as HTMLElement;
    expect(body.getAttribute('dir')).toBe('auto');
    expect(body.textContent).toBe('<b>not bold</b> & plain');
    expect(body.querySelector('b')).toBeNull();
    expect(row.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Отправлено');
    expect(row.querySelector('.tc-sr-only')?.textContent).toBe('Вы');
  });

  it('says a send is on its way, and offers Retry under its own label when it did not arrive', async () => {
    const { fixture, root } = await render((host) => {
      host.message.set(ownerMessageFixture());
      host.state.set('sending');
    });
    expect(root.querySelector('[data-testid="chat-sending"]')?.textContent).toContain('Отправляем…');
    expect(root.querySelector('[data-testid="chat-retry"]')).toBeNull();

    fixture.componentInstance.state.set('failed');
    fixture.detectChanges();
    const retry = root.querySelector('[data-testid="chat-retry"]') as HTMLButtonElement;
    expect(retry.getAttribute('aria-label')).toBe('Не отправлено. Повторить');
    expect(retry.textContent).toContain('Повторить');
    retry.click();
    expect(fixture.componentInstance.retried).toBe(1);
  });

  it('says under the owner’s command why it ran nothing, in the console’s words (#1553 slice 3)', async () => {
    const { root } = await render((host) => {
      host.message.set(ownerMessageFixture({ body: 'запускай' }));
      host.refused.set({ kind: 'run.start', reason: 'start-off' });
    });
    const line = root.querySelector('[data-testid="chat-command-refused"]') as HTMLElement;
    expect(line.getAttribute('data-reason')).toBe('start-off');
    expect(line.textContent?.trim()).toBe(
      'Запуск из чата пока выключен. Запустите команду кнопкой «Запустить команду» на «Доске».',
    );
  });

  it('says that a decision word alone decides nothing (#1553 slice 4)', async () => {
    const { root } = await render((host) => {
      host.message.set(ownerMessageFixture({ body: 'одобряю' }));
      host.refused.set({ kind: 'decision.approve', reason: 'decision-needs-card' });
    });
    expect(root.querySelector('[data-testid="chat-command-refused"]')?.textContent?.trim()).toBe(
      'Одно это слово ничего не решает. Решение принимается на карточке под ответом PM или на странице задачи.',
    );
  });

  it('shows no refusal line without one, and projects a card under either author', async () => {
    const owner = await render((host) => host.message.set(ownerMessageFixture()));
    expect(owner.root.querySelector('[data-testid="chat-command-refused"]')).toBeNull();
    expect(owner.root.querySelector('[data-testid="projected"]')?.textContent).toBe('card');
    TestBed.resetTestingModule();
    const pm = await render();
    expect(pm.root.querySelector('[data-testid="projected"]')?.textContent).toBe('card');
  });

  it.each([
    ['team.pause', 'не поставило команду на паузу'],
    ['team.resume', 'не сняло паузу'],
    ['run.stop', 'не остановило команду'],
    ['run.start', 'кнопкой «Запустить команду»'],
  ] as const)('says that %s sent with a file ran nothing (#1555)', async (kind, words) => {
    const { fixture, root } = await render((host) => host.message.set(ownerMessageFixture()));
    expect(root.querySelector('[data-testid="chat-command-with-files"]')).toBeNull();
    fixture.componentInstance.withFiles.set(kind);
    fixture.detectChanges();
    const line = root.querySelector('[data-testid="chat-command-with-files"]') as HTMLElement;
    expect(line.getAttribute('data-kind')).toBe(kind);
    expect(line.textContent).toContain(words);
  });

  it('draws no text for files sent alone, and names them only when they are not shown (#1555)', async () => {
    const file = { id: '01KD0000000000000000000001' };
    const { fixture, root } = await render((host) =>
      host.message.set({ ...ownerMessageFixture({ body: '[files]' }), attachments: [file] as never }),
    );
    expect(root.querySelector('[data-testid="chat-body"]')).toBeNull();
    fixture.componentInstance.message.set(ownerMessageFixture({ body: '[files]' }));
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="chat-body"]')?.textContent).toBe('Приложены файлы');
  });
});
