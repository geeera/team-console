import {
  axisTicksOf,
  barPath,
  columnsOf,
  heatStepOf,
  isAxisLabelShown,
  linePathOf,
  niceMax,
  SEGMENT_GAP,
  sparkOf,
  spreadPair,
  stackedColumnsOf,
  stageBarsOf,
  tickDigitsOf,
} from './chart-geometry';

describe('barPath', () => {
  it('draws nothing for a bar with no area', () => {
    expect(barPath(0, 0, 0, 10, 'top')).toBe('');
    expect(barPath(0, 0, 10, 0, 'right')).toBe('');
  });

  it('rounds only the data end', () => {
    expect(barPath(0, 0, 20, 10, 'none')).toBe('M0,0h20v10h-20Z');
    expect(barPath(0, 0, 20, 10, 'right')).toContain('a4,4 0 0 1 4,4');
    expect(barPath(0, 0, 10, 20, 'top').startsWith('M0,20')).toBe(true);
  });

  it('never rounds past half the bar', () => {
    expect(barPath(0, 0, 4, 10, 'right')).toContain('a2,2');
  });
});

describe('niceMax', () => {
  it('rounds up to the next round number', () => {
    expect(niceMax(0)).toBe(1);
    expect(niceMax(-3)).toBe(1);
    expect(niceMax(3.2)).toBe(4);
    expect(niceMax(47)).toBe(50);
    expect(niceMax(0.22)).toBe(0.25);
    expect(niceMax(100)).toBe(100);
  });
});

describe('axisTicksOf', () => {
  it.each([0.25, 0.3, 0.4, 0.8, 1, 1.5, 2.5, 3, 4, 6, 8, 15, 25])(
    'ends exactly on %s with round steps',
    (max) => {
      const ticks = axisTicksOf(max);
      expect(ticks[0]).toBe(0);
      expect(ticks.at(-1)).toBeCloseTo(max, 9);
      expect(ticks.length).toBeGreaterThanOrEqual(3);
    },
  );

  it('reads cleanly under a day and above ten', () => {
    expect(axisTicksOf(0.3)).toEqual([0, 0.1, 0.2, 0.3]);
    expect(axisTicksOf(0.8)).toEqual([0, 0.2, 0.4, 0.6, 0.8]);
    expect(axisTicksOf(15)).toEqual([0, 5, 10, 15]);
  });
});

describe('isAxisLabelShown', () => {
  it('shows every label while they fit, then every other one ending on the latest', () => {
    expect([0, 1, 2].map((i) => isAxisLabelShown(i, 3, 8))).toEqual([true, true, true]);
    expect([0, 1, 2, 3, 4].map((i) => isAxisLabelShown(i, 5, 4))).toEqual([true, false, true, false, true]);
    expect([0, 1, 2, 3].map((i) => isAxisLabelShown(i, 4, 3))).toEqual([false, true, false, true]);
  });
});

describe('linePathOf', () => {
  const box = { width: 100, height: 60, top: 10, bottom: 10, left: 0, right: 0, max: 1 };

  it('spaces buckets evenly and scales values into the plot', () => {
    const path = linePathOf([0, 0.5, 1], box);
    expect(path.points).toEqual([
      { x: 0, y: 50 },
      { x: 50, y: 30 },
      { x: 100, y: 10 },
    ]);
    expect(path.line).toBe('M0,50L50,30L100,10');
    expect(path.end).toEqual({ x: 100, y: 10 });
  });

  it('breaks the line at an unknown bucket instead of drawing a zero', () => {
    const path = linePathOf([0.2, null, 0.4, 0.6], box);
    expect(path.points[1]).toBeNull();
    expect(path.line.match(/M/g)).toHaveLength(2);
    expect(path.area.match(/Z/g)).toHaveLength(2);
  });

  it('clamps a value above the box', () => {
    expect(linePathOf([3], box).points[0]).toEqual({ x: 100, y: 10 });
  });

  it('has no end with nothing known', () => {
    expect(linePathOf([null, null], box)).toMatchObject({ line: '', area: '', end: null });
  });
});

describe('sparkOf', () => {
  it('fits the series into its box and ends on the last known value', () => {
    const spark = sparkOf([1, 3, null], 120, 32);
    expect(spark.end?.x).toBe(60);
    expect(spark.end?.y).toBeCloseTo(4, 5);
  });

  it('draws a flat series without dividing by zero', () => {
    expect(sparkOf([0, 0], 120, 32).line).not.toContain('NaN');
  });
});

describe('stageBarsOf', () => {
  const box = { width: 300, labelW: 50, valueW: 50, rowH: 26, barH: 14, top: 8 };

  it('stacks the series of each row on one scale, leaving a gap between segments', () => {
    const geometry = stageBarsOf(
      [
        [1, 1, 2],
        [0, 2, 0],
      ],
      box,
    );
    const [first, second] = geometry.rows;
    expect(geometry.plotW).toBe(200);
    expect(first?.total).toBe(4);
    expect(first?.endX).toBe(250);
    expect(first?.segments.map((s) => s.series)).toEqual([0, 1, 2]);
    expect(first?.segments[0]?.w).toBe(50 - SEGMENT_GAP);
    expect(first?.segments[2]?.w).toBe(100);
    expect(second?.segments).toHaveLength(1);
    expect(second?.segments[0]).toMatchObject({ x: 50, w: 100, series: 1 });
  });

  it('labels the axis in round steps', () => {
    expect(stageBarsOf([[1.2, 0.3, 0]], box).ticks.map((tick) => tick.value)).toEqual([0, 0.5, 1, 1.5]);
  });

  it('never puts a tick past the end of the plot', () => {
    const geometry = stageBarsOf([[1, 0.6, 0.6]], box);
    expect(geometry.ticks.map((tick) => tick.value)).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
    expect(Math.max(...geometry.ticks.map((tick) => tick.x))).toBe(box.width - box.valueW);
  });

  it('makes room below the last row for the axis', () => {
    const geometry = stageBarsOf([[1], [1], [1]], box);
    expect(geometry.axisY).toBe(8 + 3 * 26 + 4);
    expect(geometry.height).toBeGreaterThan(geometry.axisY);
  });
});

describe('columnsOf', () => {
  const box = { width: 200, height: 120, top: 20, bottom: 20, maxColW: 24 };

  it('centres a column in each band on a shared scale', () => {
    const geometry = columnsOf(
      [
        { value: 5, outline: 0 },
        { value: 10, outline: 0 },
      ],
      box,
    );
    expect(geometry.base).toBe(100);
    expect(geometry.max).toBe(10);
    expect(geometry.columns.map((c) => c.cx)).toEqual([50, 150]);
    expect(geometry.columns[1]?.capY).toBe(20 - 6);
    expect(geometry.columns[0]).toMatchObject({ hitX: 0, hitW: 100, outline: null });
  });

  it('puts the outlined segment above the solid one', () => {
    const [column] = columnsOf([{ value: 6, outline: 2 }], box).columns;
    expect(column?.outline).not.toBeNull();
    expect((column?.outline?.y ?? 0) + (column?.outline?.h ?? 0)).toBeLessThan(100 - 60);
  });
});

describe('tickDigitsOf', () => {
  it('follows the step, so labels never repeat (#1221)', () => {
    expect(tickDigitsOf(axisTicksOf(0.2))).toBe(2);
    expect(tickDigitsOf(axisTicksOf(0.3))).toBe(1);
    expect(tickDigitsOf(axisTicksOf(15))).toBe(0);
    expect(tickDigitsOf([0, 0.25, 0.5])).toBe(2);
  });

  it('never asks for more than three digits', () => {
    expect(tickDigitsOf([0, 0.00001])).toBe(3);
    expect(tickDigitsOf([])).toBe(0);
  });
});

describe('spreadPair', () => {
  it('keeps labels that are already apart', () => {
    expect(spreadPair(10, 40, 14)).toEqual([10, 40]);
  });

  it('pushes close labels apart around their middle, keeping their order', () => {
    expect(spreadPair(50, 54, 14)).toEqual([45, 59]);
    expect(spreadPair(54, 50, 14)).toEqual([59, 45]);
  });

  it('moves a pushed pair back inside the plot as one, still a gap apart', () => {
    expect(spreadPair(126, 126, 18, [20, 119])).toEqual([101, 119]);
    expect(spreadPair(20, 22, 18, [20, 119])).toEqual([20, 38]);
    expect(spreadPair(60, 64, 18, [20, 119])).toEqual([53, 71]);
  });
});

describe('stackedColumnsOf', () => {
  const box = { width: 340, height: 140, top: 20, bottom: 20, left: 40, maxColW: 24 };

  it('stacks each column from the baseline up on one scale, rounding only the top', () => {
    const geometry = stackedColumnsOf(
      [
        [30, 10],
        [0, 40],
        [0, 0],
      ],
      box,
    );
    expect(geometry.base).toBe(120);
    expect(geometry.ticks.at(-1)?.value).toBe(40);
    expect(geometry.ticks.at(-1)?.y).toBe(20);
    const [first, second, third] = geometry.columns;
    expect(first?.segments.map((s) => s.series)).toEqual([0, 1]);
    expect(first?.segments[0]?.d.startsWith('M')).toBe(true);
    expect(first?.segments[1]?.d).toContain('a');
    expect(first?.capY).toBe(14);
    expect(second?.segments.map((s) => s.series)).toEqual([1]);
    expect(third?.segments).toEqual([]);
    expect(third?.total).toBe(0);
  });

  it('leaves a gap between the segments of one column', () => {
    const [column] = stackedColumnsOf([[20, 20]], box).columns;
    // 100 px of plot for 40: the lower 20 is 50 px tall less the gap, from the baseline.
    expect(column?.segments[0]?.d).toContain(`v${String(50 - SEGMENT_GAP)}`);
  });

  it('centres columns in equal bands after the axis', () => {
    const geometry = stackedColumnsOf([[1], [1]], box);
    expect(geometry.columns.map((c) => c.cx)).toEqual([115, 265]);
    expect(geometry.columns[1]?.hitX).toBe(190);
    expect(geometry.columns[1]?.hitW).toBe(150);
  });
});

describe('heatStepOf', () => {
  it('reads busy minutes by quarter of the hour', () => {
    expect(heatStepOf(0)).toBe(0);
    expect(heatStepOf(-1)).toBe(0);
    expect(heatStepOf(Number.NaN)).toBe(0);
    expect(heatStepOf(1)).toBe(1);
    expect(heatStepOf(15)).toBe(1);
    expect(heatStepOf(16)).toBe(2);
    expect(heatStepOf(45)).toBe(3);
    expect(heatStepOf(60)).toBe(4);
    expect(heatStepOf(90)).toBe(4);
  });
});
