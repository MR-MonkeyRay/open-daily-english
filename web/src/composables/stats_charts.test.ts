/**
 * @fileoverview Unit tests for pure statistical geometry algorithms (`stats_charts.ts`).
 */

import {describe, expect, it} from 'vitest';
import {
  computeCircadianMatrix,
  computePolarRose,
  computeDonutSlices,
  computeMovingAverage,
  computeRadarGeometry,
  computeSparklineGeometry,
  computeSquarifiedTreemap,
  computeWaffleAllocation,
} from './stats_charts';

describe('stats_charts geometry & math engine', () => {
  it('computes overshoot-free monotone cubic sparkline paths', () => {
    expect(computeSparklineGeometry([])).toBeNull();
    const single = computeSparklineGeometry([42], 100, 30, 4);
    expect(single).not.toBeNull();
    expect(single!.linePath).toContain('M ');

    const multi = computeSparklineGeometry([10, 80, 20, 120, 60], 100, 30, 3);
    expect(multi).not.toBeNull();
    expect(multi!.min).toBe(10);
    expect(multi!.max).toBe(120);
    expect(multi!.linePath).toContain('C ');
    expect(multi!.areaPath).toMatch(/Z$/);
    expect(multi!.lastX).toBe(97);
  });

  it('computes moving average while strictly preserving null uncollected buckets', () => {
    const out = computeMovingAverage([null, null, 10, 20, 30, null, 40], 3);
    expect(out).toEqual([null, null, 10, 15, 20, null, 35]);
  });

  it('converges doughnut tails into Other and prevents single-slice 12-o-clock crack', () => {
    const single = computeDonutSlices([
      {id: 'json', label: 'JSON', count: 500, tone: 'accent'},
    ]);
    expect(single.total).toBe(500);
    expect(single.slices).toHaveLength(1);
    expect(single.slices[0]!.isFullCircle).toBe(true);

    const eightFormats = computeDonutSlices(
      [
        {id: 'json', label: 'JSON', count: 800, tone: 'accent'},
        {id: 'md', label: 'Markdown', count: 100, tone: 'tech'},
        {id: 'txt', label: 'Text', count: 50, tone: 'brass'},
        {id: 'svg', label: 'SVG', count: 25, tone: 'literary'},
        {id: 'csv', label: 'CSV', count: 10, tone: 'slate'},
        {id: 'xml', label: 'XML', count: 8, tone: 'slate'},
        {id: 'yaml', label: 'YAML', count: 5, tone: 'slate'},
        {id: 'js', label: 'JS', count: 2, tone: 'slate'},
      ],
      {maxSlices: 5, otherLabel: 'Other (4)'},
    );
    expect(eightFormats.total).toBe(1000);
    expect(eightFormats.slices).toHaveLength(5);
    const other = eightFormats.slices[4]!;
    expect(other.isOther).toBe(true);
    expect(other.count).toBe(25);
    expect(other.memberIds).toEqual(['csv', 'xml', 'yaml', 'js']);
    expect(eightFormats.slices.every((s) => !s.isFullCircle && s.pathD.startsWith('M '))).toBe(true);
  });

  it('projects 6-axis regular hexagonal radar geometry cleanly', () => {
    const radar = computeRadarGeometry([
      {id: 'A1', label: 'A1', count: 120},
      {id: 'A2', label: 'A2', count: 180},
      {id: 'B1', label: 'B1', count: 240},
      {id: 'B2', label: 'B2', count: 210},
      {id: 'C1', label: 'C1', count: 95},
      {id: 'C2', label: 'C2', count: 0},
    ]);
    expect(radar.rings).toHaveLength(4);
    expect(radar.vertices).toHaveLength(6);
    expect(radar.maxCount).toBe(240);
    expect(radar.polygonPoints.split(' ')).toHaveLength(6);
  });

  it('partitions Squarified Treemap cells covering 100% of total area', () => {
    const cells = computeSquarifiedTreemap(
      [
        {id: 'n', label: 'n.', count: 4000, tone: 'accent'},
        {id: 'adj', label: 'adj.', count: 2200, tone: 'tech'},
        {id: 'v', label: 'v.', count: 1800, tone: 'brass'},
        {id: 'adv', label: 'adv.', count: 600, tone: 'literary'},
        {id: 'prep', label: 'prep.', count: 80, tone: 'slate'},
      ],
      100,
      100,
    );
    expect(cells).toHaveLength(5);
    const totalArea = cells.reduce((sum, c) => sum + c.w * c.h, 0);
    expect(totalArea).toBeGreaterThan(9950);
    expect(totalArea).toBeLessThan(10050);
    expect(cells[0]!.tier).toBe('lg');
    expect(cells[4]!.tier).toBe('sm');
  });

  it('allocates exact 100 waffle tiles with a 1-tile floor for small positive tiers', () => {
    const waffle = computeWaffleAllocation(
      [
        {id: 'NGSL', label: 'NGSL', count: 2801, tone: 'accent'},
        {id: 'BSL', label: 'BSL', count: 1700, tone: 'tech'},
        {id: 'TSL', label: 'TSL', count: 1200, tone: 'brass'},
        {id: 'NAWL', label: 'NAWL', count: 15, tone: 'literary'},
      ],
      100,
    );
    expect(waffle.cells).toHaveLength(100);
    const nawl = waffle.tiers.find((t) => t.id === 'NAWL');
    expect(nawl?.cells).toBeGreaterThanOrEqual(1);
    const sumCells = waffle.tiers.reduce((s, t) => s + t.cells, 0);
    expect(sumCells).toBe(100);
  });

  it('folds 24 hourly counts into 4×6 circadian quadrants with 5-tier heat levels', () => {
    const hours = Array.from({length: 24}, (_, h) => (h === 9 ? 100 : h * 2));
    const mat = computeCircadianMatrix(hours, 10);
    expect(mat.quadrants).toHaveLength(4);
    expect(mat.peakHour).toBe(9);
    expect(mat.peakValue).toBe(100);
    const morning = mat.quadrants[1]!;
    expect(morning.id).toBe('morning');
    expect(morning.cells[3]!.isPeak).toBe(true);
    expect(morning.cells[3]!.heatLevel).toBe(4);
    expect(morning.cells[4]!.isInProgress).toBe(true);
  });

  it('computes equal-angle area-proportional Nightingale Polar Rose petals without overlap', () => {
    const rose = computePolarRose(
      [
        {id: 'n', label: 'n.', fullName: 'Noun', count: 412500, tone: 'accent'},
        {id: 'adj', label: 'adj.', fullName: 'Adjective', count: 148200, tone: 'tech'},
        {id: 'v', label: 'v.', fullName: 'Verb', count: 118400, tone: 'brass'},
        {id: 'adv', label: 'adv.', fullName: 'Adverb', count: 46800, tone: 'literary'},
        {id: 'phrase', label: 'phr.', fullName: 'Phrase', count: 31200, tone: 'slate'},
        {id: 'prep', label: 'prep.', fullName: 'Preposition', count: 7400, tone: 'accent'},
        {id: 'conj', label: 'conj.', fullName: 'Conjunction', count: 4100, tone: 'slate'},
      ],
      {maxPetals: 6, otherLabel: 'etc.', otherFullName: 'Other POS'},
    );
    expect(rose.petals).toHaveLength(6);
    expect(rose.rings).toHaveLength(3);
    expect(rose.petals[0]!.outerRadius).toBeGreaterThan(rose.petals[3]!.outerRadius);
    expect(rose.petals[5]!.id).toBe('__other__');
    expect(rose.petals[5]!.count).toBe(11500);
  });
});
