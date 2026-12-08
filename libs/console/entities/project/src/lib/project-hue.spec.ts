import { PROJECT_HUES, projectHueOf } from './project-hue';

describe('projectHueOf', () => {
  it('gives a project the same hue every time', () => {
    expect(projectHueOf('team-console')).toBe(projectHueOf('team-console'));
  });

  it('always answers one of the six role hues, the empty slug included', () => {
    for (const slug of ['', 'a', 'team-console', 'shop-api', 'docs-site', 'проект']) {
      expect(PROJECT_HUES).toContain(projectHueOf(slug));
    }
  });

  it('spreads projects over the hues', () => {
    const hues = new Set(Array.from({ length: 60 }, (_, n) => projectHueOf(`project-${String(n)}`)));
    expect(hues.size).toBe(PROJECT_HUES.length);
  });
});
