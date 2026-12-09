/**
 * `document`, except for its `location`: a test double for code that reloads the page. jsdom's own `Location`
 * refuses a redefined `reload` (non-configurable), so the double replaces the whole `location` instead.
 */
export function documentWithLocation(location: Partial<Location>, base: Document = document): Document {
  return new Proxy(base, {
    get: (target, prop) => {
      if (prop === 'location') {
        return location;
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
