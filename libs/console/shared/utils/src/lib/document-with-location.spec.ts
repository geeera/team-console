import { documentWithLocation } from './document-with-location';

describe('documentWithLocation', () => {
  it('answers location with the double', () => {
    const reload = vi.fn();
    const proxy = documentWithLocation({ reload });

    proxy.location.reload();

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps the rest of the document working, methods bound to the real one', () => {
    const proxy = documentWithLocation({});
    const { createElement } = proxy;

    expect(createElement('p').tagName).toBe('P');
    expect(proxy.body).toBe(document.body);
  });
});
