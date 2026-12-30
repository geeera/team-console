/** Whether a request goes to this console's own api, the only one its interceptors act on. */
export function isApiRequest(url: string, document: Document): boolean {
  const base = document.baseURI;
  const target = new URL(url, base);
  return (
    target.origin === new URL(base).origin &&
    (target.pathname === '/api' || target.pathname.startsWith('/api/'))
  );
}
