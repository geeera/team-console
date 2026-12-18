import type { TeamGraphEdge } from '@console/entities/team-graph';
import { edgePathOf, type Box } from './edge-path';

const box = (left: number, top: number, width = 100, height = 60): Box => ({ left, top, width, height });
const edge = (overrides: Partial<TeamGraphEdge> = {}): TeamGraphEdge => ({
  from: 'pm',
  to: 'queue',
  kind: 'flow',
  look: 'idle',
  isDotted: false,
  label: null,
  ...overrides,
});

describe('edgePathOf', () => {
  it('joins side by side boxes from the right edge to the left one', () => {
    const path = edgePathOf(edge(), box(0, 0), box(200, 0), false);
    expect(path.d).toBe('M100,30 C150,30 150,30 200,30');
    expect(path.key).toBe('pm-queue-flow');
  });

  it('joins stacked boxes from the bottom to the top', () => {
    expect(edgePathOf(edge(), box(0, 0), box(0, 100), true).d).toBe('M50,60 C50,80 50,80 50,100');
  });

  it('climbs into a box above (the PM asking the owner)', () => {
    expect(edgePathOf(edge({ from: 'pm', to: 'you' }), box(0, 100), box(0, 0), false).d).toBe(
      'M50,100 C50,80 50,80 50,60',
    );
  });

  it('swings the rework edge under the gates on a Mac and along the left on the phone, with its label', () => {
    const label = { key: 'teamGraph.edge.rework', params: { n: 2 } };
    const back = edge({ from: 'security', to: 'developers', kind: 'back', label });
    const wide = edgePathOf(back, box(400, 100), box(200, 0), false);
    expect(wide.d).toBe('M450,160 C450,188 250,188 250,60');
    expect([wide.labelX, wide.labelY]).toEqual([350, 181]);
    expect(wide.label).toEqual(label);
    expect(wide.isLabelUpright).toBe(false);
    const narrow = edgePathOf(back, box(40, 300), box(30, 100), true);
    expect(narrow.d).toBe('M40,330 C2,330 2,130 30,130');
    expect(narrow).toMatchObject({ labelX: 9, labelY: 230, isLabelUpright: true });
  });

  it('draws the run’s wait for the owner from the orchestrator into the side of «Вы»', () => {
    const owner = edge({ from: 'orchestrator', to: 'you', kind: 'owner', look: 'warning', isDotted: true });
    const path = edgePathOf(owner, box(300, 100), box(0, 0), false);
    expect(path.d).toBe('M350,100 C350,30 350,30 100,30');
    expect(path).toMatchObject({ look: 'warning', isDotted: true });
  });
});
