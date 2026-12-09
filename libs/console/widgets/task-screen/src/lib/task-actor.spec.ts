import { actorGlyphOf } from './task-actor';

describe('actorGlyphOf', () => {
  it('draws you for the owner and the stage of a team role', () => {
    expect(actorGlyphOf({ kind: 'owner', name: 'owner' })).toBe('you');
    expect(actorGlyphOf({ kind: 'job', name: 'dev' })).toBe('developers');
    expect(actorGlyphOf({ kind: 'job', name: 'qa' })).toBe('qa');
  });

  it('draws a helper role with its own glyph (#1259)', () => {
    expect(actorGlyphOf({ kind: 'job', name: 'architect' })).toBe('architect');
    expect(actorGlyphOf({ kind: 'job', name: 'scribe' })).toBe('scribe');
  });

  it('draws nothing for the system, an import or a name that is not a role', () => {
    expect(actorGlyphOf({ kind: 'system', name: 'system' })).toBeNull();
    expect(actorGlyphOf({ kind: 'import', name: 'qa' })).toBeNull();
    expect(actorGlyphOf({ kind: 'job', name: 'constructor' })).toBeNull();
  });
});
