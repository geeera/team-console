// Its own file: the app shell reads it at start, and the bundler takes whole files, so the item model stays lazy.
const ITEM_NUMBER = /^[1-9][0-9]{0,8}$/;

/** The item number of a `/p/:slug/t/:n` segment: a bare number only, so a route never carries a key or a path. */
export function itemNumberOfSegment(segment: string | null | undefined): number | null {
  return segment !== null && segment !== undefined && ITEM_NUMBER.test(segment) ? Number(segment) : null;
}

/** The console route of an item, as the board, Find and Needs you link it. */
export function itemRouteOf(slug: string, number: number): string[] {
  return ['/p', slug, 't', String(number)];
}
