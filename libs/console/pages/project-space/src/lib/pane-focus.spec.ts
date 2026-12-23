import { closesPaneOn, returnFocusToOpener } from './pane-focus';

function escapeFrom(target: Element, prevented = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  let seen: KeyboardEvent | null = null;
  target.ownerDocument.addEventListener('keydown', (e) => (seen = e as KeyboardEvent), { once: true });
  if (prevented) {
    target.addEventListener('keydown', (e) => e.preventDefault(), { once: true });
  }
  target.dispatchEvent(event);
  return seen ?? event;
}

describe('closesPaneOn (#1517 P1-7)', () => {
  afterEach(() => document.body.replaceChildren());

  it('closes on an Escape from a button or the pane itself', () => {
    document.body.innerHTML = '<section tabindex="-1"><button type="button">Изменить</button></section>';
    expect(closesPaneOn(escapeFrom(document.querySelector('button') as Element))).toBe(true);
    expect(closesPaneOn(escapeFrom(document.querySelector('section') as Element))).toBe(true);
  });

  it('leaves an Escape from text entry to the field', () => {
    document.body.innerHTML = `
      <input type="text" /><textarea></textarea>
      <div contenteditable="true"><span id="inside">x</span></div><div role="combobox" tabindex="0"></div>`;
    // Built, not written: the design lint refuses a native list box in any markup.
    document.body.append(document.createElement('select'));
    for (const selector of ['input', 'textarea', 'select', '#inside', '[role="combobox"]']) {
      expect(closesPaneOn(escapeFrom(document.querySelector(selector) as Element))).toBe(false);
    }
  });

  it('still closes from a radio or a checkbox, which have no Escape of their own', () => {
    document.body.innerHTML = '<input type="radio" /><input type="checkbox" />';
    expect(closesPaneOn(escapeFrom(document.querySelector('[type="radio"]') as Element))).toBe(true);
    expect(closesPaneOn(escapeFrom(document.querySelector('[type="checkbox"]') as Element))).toBe(true);
  });

  it('never closes on an Escape something inside already handled', () => {
    document.body.innerHTML = '<button type="button">Закрыть меню</button>';
    expect(closesPaneOn(escapeFrom(document.querySelector('button') as Element, true))).toBe(false);
  });
});

describe('returnFocusToOpener (#1517 P2-7)', () => {
  let main: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    main = document.createElement('main');
    main.tabIndex = -1;
    document.body.append(main);
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  const flushMutations = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('focuses the link to the pane at once when the board is already there', () => {
    main.innerHTML = '<a href="/p/tc/t/3">TC-3</a><a href="/p/tc/t/7">TC-7</a>';
    returnFocusToOpener(main, '/p/tc/t/7');
    expect(document.activeElement?.textContent).toBe('TC-7');
  });

  it('waits for the board to draw the link', async () => {
    returnFocusToOpener(main, '/p/tc/run');
    main.innerHTML = '<p>Loading</p>';
    await flushMutations();
    expect(document.activeElement).toBe(document.body);

    main.innerHTML = '<a href="/p/tc/run">Команда</a>';
    await flushMutations();
    expect(document.activeElement?.textContent).toBe('Команда');
  });

  it('never takes focus from where the owner has moved since', async () => {
    const elsewhere = document.createElement('button');
    document.body.append(elsewhere);
    returnFocusToOpener(main, '/p/tc/t/7');
    elsewhere.focus();
    main.innerHTML = '<a href="/p/tc/t/7">TC-7</a>';
    await flushMutations();
    vi.advanceTimersByTime(10_000);
    expect(document.activeElement).toBe(elsewhere);
  });

  it('focuses the content when no link to the pane shows up in time', () => {
    main.innerHTML = '<a href="/p/tc/t/3">TC-3</a>';
    returnFocusToOpener(main, '/p/tc/t/7', 1000);
    vi.advanceTimersByTime(1000);
    expect(document.activeElement).toBe(main);
  });

  it(
    'stops a still-pending watch once another one starts (#1548): no page owns its lifetime, so a later ' +
      'navigation that never opened this file is the only thing left to cancel it, else a stale watch could ' +
      'steal focus back to the first pane once its row reappears',
    async () => {
      returnFocusToOpener(main, '/p/tc/t/7');
      returnFocusToOpener(main, '/p/tc/t/9');
      // The first pane's own row reappearing (e.g. the board redrawing while the owner is already on task 9)
      // must not pull focus away from wherever task 9 sits it.
      main.innerHTML = '<a href="/p/tc/t/7">TC-7</a>';
      await flushMutations();
      expect(document.activeElement).toBe(document.body);

      main.innerHTML += '<a href="/p/tc/t/9">TC-9</a>';
      await flushMutations();
      expect(document.activeElement?.textContent).toBe('TC-9');
    },
  );
});
