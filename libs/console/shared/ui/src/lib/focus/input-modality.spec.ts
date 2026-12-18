import { INPUT_MODALITY_ATTRIBUTE, modalityOfEvent, trackInputModality } from './input-modality';

describe('modalityOfEvent', () => {
  it('reads a pointer press as pointer', () => {
    expect(modalityOfEvent({ type: 'pointerdown' })).toBe('pointer');
    expect(modalityOfEvent({ type: 'mousedown' })).toBe('pointer');
    expect(modalityOfEvent({ type: 'touchstart' })).toBe('pointer');
  });

  it('reads a key as keyboard, Tab and Enter included', () => {
    expect(modalityOfEvent({ type: 'keydown', key: 'Tab' })).toBe('keyboard');
    expect(modalityOfEvent({ type: 'keydown', key: 'Enter' })).toBe('keyboard');
    expect(modalityOfEvent({ type: 'keydown', key: 'k' })).toBe('keyboard');
  });

  it('says nothing for a modifier pressed alone or an unrelated event', () => {
    for (const key of ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']) {
      expect(modalityOfEvent({ type: 'keydown', key })).toBeNull();
    }
    expect(modalityOfEvent({ type: 'keydown' })).toBeNull();
    expect(modalityOfEvent({ type: 'focus' })).toBeNull();
  });
});

describe('trackInputModality', () => {
  const modality = (): string | null => document.documentElement.getAttribute(INPUT_MODALITY_ATTRIBUTE);
  let stop: (() => void) | null = null;

  afterEach(() => {
    stop?.();
    stop = null;
    document.documentElement.removeAttribute(INPUT_MODALITY_ATTRIBUTE);
  });

  it('starts as pointer, so a fresh load shows no arrival ring', () => {
    stop = trackInputModality(document);
    expect(modality()).toBe('pointer');
  });

  it('follows the last input: a key, then a click', () => {
    stop = trackInputModality(document);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(modality()).toBe('keyboard');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(modality()).toBe('pointer');
  });

  it('keeps keyboard when only a modifier follows', () => {
    stop = trackInputModality(document);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
    expect(modality()).toBe('keyboard');
  });

  it('sees a key whose handler stops it, since it listens in the capture phase', () => {
    stop = trackInputModality(document);
    const button = document.createElement('button');
    button.addEventListener('keydown', (event) => event.stopPropagation());
    document.body.append(button);
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(modality()).toBe('keyboard');
    button.remove();
  });

  it('stops listening when stopped', () => {
    stop = trackInputModality(document);
    stop();
    stop = null;
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(modality()).toBe('pointer');
  });
});
