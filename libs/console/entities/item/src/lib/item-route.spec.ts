import { itemNumberOfSegment } from './item-route';

describe('item route', () => {
  it('reads a route number only as a positive integer', () => {
    expect(itemNumberOfSegment('142')).toBe(142);
    expect(itemNumberOfSegment('0')).toBeNull();
    expect(itemNumberOfSegment('TC-142')).toBeNull();
    expect(itemNumberOfSegment('1e3')).toBeNull();
    expect(itemNumberOfSegment(null)).toBeNull();
  });
});
