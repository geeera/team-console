import { actorGlyphOf, actorHueOf } from './task-actor';

describe('actorGlyphOf', () => {
  it('draws you for the owner and the stage of a team role', () => {
    expect(actorGlyphOf({ kind: 'owner', name: 'owner' })).toBe('you');
    expect(actorGlyphOf({ kind: 'job', name: 'dev' })).toBe('developers');
    expect(actorGlyphOf({ kind: 'job', name: 'qa' })).toBe('qa');
  });

  it('draws nothing for the system, an import, a helper or a name that is not a role', () => {
    expect(actorGlyphOf({ kind: 'system', name: 'system' })).toBeNull();
    expect(actorGlyphOf({ kind: 'import', name: 'qa' })).toBeNull();
    expect(actorGlyphOf({ kind: 'job', name: 'architect' })).toBeNull();
    expect(actorGlyphOf({ kind: 'job', name: 'constructor' })).toBeNull();
  });
});

describe('actorHueOf', () => {
  it('gives the family hue of the actor’s stage, or none', () => {
    expect(actorHueOf({ kind: 'job', name: 'dev' })).toBe('var(--role-build)');
    expect(actorHueOf({ kind: 'owner', name: 'owner' })).toBe('var(--role-intake)');
    expect(actorHueOf({ kind: 'system', name: 'system' })).toBeNull();
  });
});
