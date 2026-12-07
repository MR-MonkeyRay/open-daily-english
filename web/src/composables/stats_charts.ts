/**
 * @fileoverview Pure geometric and statistical algorithms for the multi-chart
 * Public Statistics & Corpus Atlas view:
 * - Fritsch-Carlson monotone cubic spline SVG paths (KPI sparklines & CEFR density curves)
 * - Gap-aware moving average calculation for telemetry series
 * - Crack-free SVG doughnut ring arc geometry with Top-N + Other convergence
 * - Regular N-gon radar web and polygon projection
 * - Bruls-Huizing-van Wijk (2000) Squarified Treemap rectangle partitioning
 * - Largest-Remainder (Hare-Niemeyer) exact 100-cell Waffle allocation
 * - 4×6 Circadian quadrant folding and perceptual 5-tier heat quantization
 */

/** Output geometry for a monotone SVG sparkline or density envelope. */
export interface SparklineGeometry {
  linePath: string;
  areaPath: string;
  points: ReadonlyArray<{x: number; y: number; value: number}>;
  lastX: number;
  lastY: number;
  min: number;
  max: number;
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Builds an overshoot-free Fritsch-Carlson monotone cubic Bezier SVG path
 * from a sequence of `(x, y)` coordinates.
 */
export function buildMonotoneCubicPath(
  pts: ReadonlyArray<{x: number; y: number}>,
): string {
  const n = pts.length;
  if (n === 0) {
    return '';
  }
  const first = pts[0]!;
  if (n === 1) {
    return `M ${roundCoord(first.x)} ${roundCoord(first.y)}`;
  }
  if (n === 2) {
    const second = pts[1]!;
    return `M ${roundCoord(first.x)} ${roundCoord(first.y)} L ${roundCoord(second.x)} ${roundCoord(second.y)}`;
  }

  const dx: number[] = [];
  const dy: number[] = [];
  const secants: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const h = Math.max(1e-6, p1.x - p0.x);
    const d = p1.y - p0.y;
    dx.push(h);
    dy.push(d);
    secants.push(d / h);
  }

  const tangents: number[] = new Array<number>(n).fill(0);
  tangents[0] = secants[0]!;
  tangents[n - 1] = secants[n - 2]!;
  for (let i = 1; i < n - 1; i += 1) {
    const s0 = secants[i - 1]!;
    const s1 = secants[i]!;
    if (s0 * s1 <= 0) {
      tangents[i] = 0;
    } else {
      tangents[i] = (s0 + s1) / 2;
    }
  }

  for (let i = 0; i < n - 1; i += 1) {
    const s = secants[i]!;
    if (Math.abs(s) < 1e-9) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
      continue;
    }
    const alpha = tangents[i]! / s;
    const beta = tangents[i + 1]! / s;
    const hypot = Math.hypot(alpha, beta);
    if (hypot > 3) {
      const tau = 3 / hypot;
      tangents[i] = tau * alpha * s;
      tangents[i + 1] = tau * beta * s;
    }
  }

  const parts: string[] = [`M ${roundCoord(first.x)} ${roundCoord(first.y)}`];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const h = dx[i]!;
    const cp1x = roundCoord(p0.x + h / 3);
    const cp1y = roundCoord(p0.y + (tangents[i]! * h) / 3);
    const cp2x = roundCoord(p1.x - h / 3);
    const cp2y = roundCoord(p1.y - (tangents[i + 1]! * h) / 3);
    parts.push(
      `C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${roundCoord(p1.x)} ${roundCoord(p1.y)}`,
    );
  }
  return parts.join(' ');
}

/**
 * Computes normalized SVG sparkline line and filled area paths from numeric samples.
 */
export function computeSparklineGeometry(
  values: readonly number[],
  width = 120,
  height = 32,
  pad = 3,
): SparklineGeometry | null {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0);
  if (clean.length === 0) {
    return null;
  }

  let min = clean[0]!;
  let max = clean[0]!;
  for (const v of clean) {
    if (v < min) min = v;
    if (v > max) max = v;
  }

  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const baselineY = roundCoord(height - pad);
  const span = max - min;

  const pts =
    clean.length === 1
      ? [
          {x: pad, y: roundCoord(pad + innerH * 0.5), value: clean[0]!},
          {x: roundCoord(width - pad), y: roundCoord(pad + innerH * 0.5), value: clean[0]!},
        ]
      : clean.map((v, idx) => {
          const x = roundCoord(pad + (idx / (clean.length - 1)) * innerW);
          const norm = span > 0 ? (v - min) / span : max > 0 ? 0.55 : 0.1;
          const y = roundCoord(pad + innerH * (1 - norm));
          return {x, y, value: v};
        });

  const linePath = buildMonotoneCubicPath(pts);
  const firstPt = pts[0]!;
  const lastPt = pts[pts.length - 1]!;
  const areaPath = `${linePath} L ${lastPt.x} ${baselineY} L ${firstPt.x} ${baselineY} Z`;

  return {
    linePath,
    areaPath,
    points: pts,
    lastX: lastPt.x,
    lastY: lastPt.y,
    min,
    max,
  };
}

/**
 * Computes a trailing moving average over `series`, keeping `null` buckets `null`
 * so uncollected time spans are never distorted into zeros.
 */
export function computeMovingAverage(
  series: ReadonlyArray<number | null>,
  windowSize: number,
): Array<number | null> {
  const win = Math.max(2, Math.floor(windowSize));
  const result: Array<number | null> = [];
  for (let i = 0; i < series.length; i += 1) {
    const current = series[i];
    if (current === null || current === undefined) {
      result.push(null);
      continue;
    }
    let sum = 0;
    let count = 0;
    const start = Math.max(0, i - win + 1);
    for (let j = start; j <= i; j += 1) {
      const val = series[j];
      if (val !== null && val !== undefined) {
        sum += val;
        count += 1;
      }
    }
    result.push(count > 0 ? Math.round((sum / count) * 10) / 10 : null);
  }
  return result;
}

/** Input datum for an interactive SVG doughnut ring chart. */
export interface DonutInputItem {
  id: string;
  label: string;
  count: number;
  tone: string;
  hint?: string;
}

/** Computed SVG doughnut ring arc slice. */
export interface DonutArcSlice {
  id: string;
  label: string;
  count: number;
  share: number;
  tone: string;
  isOther: boolean;
  memberIds: readonly string[];
  pathD: string;
  isFullCircle: boolean;
}

function polarToCartesian(
  cx: number,
  cy: number,
  radius: number,
  angleDeg: number,
): {x: number; y: number} {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: roundCoord(cx + radius * Math.cos(rad)),
    y: roundCoord(cy + radius * Math.sin(rad)),
  };
}

function buildAnnularSectorPath(
  cx: number,
  cy: number,
  rOuter: number,
  rInner: number,
  startDeg: number,
  endDeg: number,
): string {
  const sweep = Math.max(0.4, endDeg - startDeg);
  const largeArc = sweep > 180 ? 1 : 0;
  const outerStart = polarToCartesian(cx, cy, rOuter, startDeg);
  const outerEnd = polarToCartesian(cx, cy, rOuter, startDeg + sweep);
  const innerEnd = polarToCartesian(cx, cy, rInner, startDeg + sweep);
  const innerStart = polarToCartesian(cx, cy, rInner, startDeg);

  return [
    `M ${outerStart.x} ${outerStart.y}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${outerEnd.x} ${outerEnd.y}`,
    `L ${innerEnd.x} ${innerEnd.y}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${innerStart.x} ${innerStart.y}`,
    'Z',
  ].join(' ');
}

/**
 * Computes SVG annular slices with automatic Top-(maxSlices-1) + Other convergence
 * and single-slice 360° crack prevention.
 */
export function computeDonutSlices(
  items: readonly DonutInputItem[],
  options: {
    maxSlices?: number;
    otherLabel?: string;
    cx?: number;
    cy?: number;
    rOuter?: number;
    rInner?: number;
    gapDeg?: number;
  } = {},
): {total: number; slices: DonutArcSlice[]} {
  const maxSlices = Math.max(2, options.maxSlices ?? 5);
  const otherLabel = options.otherLabel ?? 'Other';
  const cx = options.cx ?? 90;
  const cy = options.cy ?? 90;
  const rOuter = options.rOuter ?? 78;
  const rInner = options.rInner ?? 54;
  const gapDeg = options.gapDeg ?? 2.2;

  const positive = items
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));

  const total = positive.reduce((sum, item) => sum + item.count, 0);
  if (total <= 0 || positive.length === 0) {
    return {total: 0, slices: []};
  }

  interface RawGroup {
    id: string;
    label: string;
    count: number;
    tone: string;
    isOther: boolean;
    memberIds: string[];
  }

  let groups: RawGroup[];
  if (positive.length <= maxSlices) {
    groups = positive.map((item) => ({
      id: item.id,
      label: item.label,
      count: item.count,
      tone: item.tone,
      isOther: false,
      memberIds: [item.id],
    }));
  } else {
    const head = positive.slice(0, maxSlices - 1).map((item) => ({
      id: item.id,
      label: item.label,
      count: item.count,
      tone: item.tone,
      isOther: false,
      memberIds: [item.id],
    }));
    const tail = positive.slice(maxSlices - 1);
    const tailSum = tail.reduce((sum, item) => sum + item.count, 0);
    groups = [
      ...head,
      {
        id: '__other__',
        label: otherLabel,
        count: tailSum,
        tone: 'slate',
        isOther: true,
        memberIds: tail.map((item) => item.id),
      },
    ];
  }

  if (groups.length === 1) {
    const single = groups[0]!;
    return {
      total,
      slices: [
        {
          ...single,
          share: 1,
          pathD: '',
          isFullCircle: true,
        },
      ],
    };
  }

  // Ensure every slice gets at least 4.5 degrees of visible sweep so small slices stay clickable.
  const minSweep = 4.5;
  const totalGap = gapDeg * groups.length;
  const availableDeg = Math.max(60, 360 - totalGap);
  const rawSweeps = groups.map((g) => (g.count / total) * availableDeg);
  let deficit = 0;
  let surplusTotal = 0;
  for (const s of rawSweeps) {
    if (s < minSweep) {
      deficit += minSweep - s;
    } else {
      surplusTotal += s - minSweep;
    }
  }
  const adjustedSweeps = rawSweeps.map((s) => {
    if (s < minSweep) {
      return minSweep;
    }
    if (deficit > 0 && surplusTotal > 0) {
      return s - ((s - minSweep) / surplusTotal) * deficit;
    }
    return s;
  });

  let cursor = gapDeg / 2;
  const slices: DonutArcSlice[] = groups.map((g, idx) => {
    const sweep = adjustedSweeps[idx]!;
    const startDeg = cursor;
    const endDeg = startDeg + sweep;
    cursor = endDeg + gapDeg;
    return {
      ...g,
      share: g.count / total,
      pathD: buildAnnularSectorPath(cx, cy, rOuter, rInner, startDeg, endDeg),
      isFullCircle: false,
    };
  });

  return {total, slices};
}

/** Input axis for a regular polygon radar chart. */
export interface RadarAxisInput {
  id: string;
  label: string;
  count: number;
}

/** Projected vertex and label metadata for an SVG radar chart. */
export interface RadarVertex {
  id: string;
  label: string;
  count: number;
  shareOfMax: number;
  axisX: number;
  axisY: number;
  pointX: number;
  pointY: number;
  labelX: number;
  labelY: number;
  textAnchor: 'middle' | 'start' | 'end';
}

/** Computed geometry for an N-axis regular radar chart. */
export interface RadarGeometry {
  rings: readonly string[];
  polygonPoints: string;
  vertices: readonly RadarVertex[];
  maxCount: number;
  totalCount: number;
}

/**
 * Projects N ordered axes (`A1..C2`) onto a regular polygon centered at `(cx, cy)`.
 */
export function computeRadarGeometry(
  axes: readonly RadarAxisInput[],
  options: {cx?: number; cy?: number; radius?: number; labelOffset?: number} = {},
): RadarGeometry {
  const cx = options.cx ?? 110;
  const cy = options.cy ?? 104;
  const radius = options.radius ?? 66;
  const labelOffset = options.labelOffset ?? 18;
  const n = axes.length;
  if (n === 0) {
    return {rings: [], polygonPoints: '', vertices: [], maxCount: 0, totalCount: 0};
  }

  let maxCount = 0;
  let totalCount = 0;
  for (const a of axes) {
    const c = Math.max(0, a.count);
    totalCount += c;
    if (c > maxCount) {
      maxCount = c;
    }
  }

  const ringSteps = [0.25, 0.5, 0.75, 1];
  const rings = ringSteps.map((ratio) =>
    axes
      .map((_, i) => {
        const angleDeg = (360 / n) * i;
        const p = polarToCartesian(cx, cy, radius * ratio, angleDeg);
        return `${p.x},${p.y}`;
      })
      .join(' '),
  );

  const vertices: RadarVertex[] = axes.map((axis, i) => {
    const angleDeg = (360 / n) * i;
    const count = Math.max(0, axis.count);
    const shareOfMax = maxCount > 0 ? count / maxCount : 0;
    const effectiveRatio =
      maxCount <= 0 ? 0 : count > 0 ? Math.max(0.12, shareOfMax) : 0.03;

    const axisEnd = polarToCartesian(cx, cy, radius, angleDeg);
    const dataPt = polarToCartesian(cx, cy, radius * effectiveRatio, angleDeg);
    const labelPt = polarToCartesian(cx, cy, radius + labelOffset, angleDeg);

    let textAnchor: 'middle' | 'start' | 'end' = 'middle';
    if (labelPt.x > cx + 8) {
      textAnchor = 'start';
    } else if (labelPt.x < cx - 8) {
      textAnchor = 'end';
    }

    return {
      id: axis.id,
      label: axis.label,
      count,
      shareOfMax,
      axisX: axisEnd.x,
      axisY: axisEnd.y,
      pointX: dataPt.x,
      pointY: dataPt.y,
      labelX: labelPt.x,
      labelY: labelPt.y,
      textAnchor,
    };
  });

  const polygonPoints = vertices.map((v) => `${v.pointX},${v.pointY}`).join(' ');
  return {rings, polygonPoints, vertices, maxCount, totalCount};
}

/** Input item for Squarified Treemap layout. */
export interface TreemapInputItem {
  id: string;
  label: string;
  fullName?: string;
  count: number;
  tone: string;
}

/** Output rectangle cell in `[0..width] × [0..height]` percentage or viewBox space. */
export interface TreemapCell {
  id: string;
  label: string;
  fullName: string;
  count: number;
  share: number;
  tone: string;
  x: number;
  y: number;
  w: number;
  h: number;
  tier: 'lg' | 'md' | 'sm';
}

interface NormalizedTreemapNode extends TreemapInputItem {
  area: number;
  share: number;
}

function worstAspectRatio(areas: readonly number[], sideLength: number): number {
  if (areas.length === 0 || sideLength <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  let sum = 0;
  let minA = Number.POSITIVE_INFINITY;
  let maxA = 0;
  for (const a of areas) {
    sum += a;
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
  }
  if (sum <= 0 || minA <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  const s2 = sum * sum;
  const w2 = sideLength * sideLength;
  return Math.max((w2 * maxA) / s2, s2 / (w2 * minA));
}

/**
 * Bruls-Huizing-van Wijk (2000) Squarified Treemap layout in `(0..width, 0..height)`.
 */
export function computeSquarifiedTreemap(
  items: readonly TreemapInputItem[],
  width = 100,
  height = 100,
): TreemapCell[] {
  const positive = items
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const total = positive.reduce((sum, item) => sum + item.count, 0);
  if (total <= 0 || positive.length === 0 || width <= 0 || height <= 0) {
    return [];
  }

  const totalArea = width * height;
  const nodes: NormalizedTreemapNode[] = positive.map((item) => ({
    ...item,
    share: item.count / total,
    area: (item.count / total) * totalArea,
  }));

  const cells: TreemapCell[] = [];
  let rectX = 0;
  let rectY = 0;
  let rectW = width;
  let rectH = height;

  let idx = 0;
  while (idx < nodes.length) {
    const shorterSide = Math.min(rectW, rectH);
    if (shorterSide <= 1e-6) {
      break;
    }

    const row: NormalizedTreemapNode[] = [nodes[idx]!];
    idx += 1;

    while (idx < nodes.length) {
      const candidate = nodes[idx]!;
      const currentWorst = worstAspectRatio(
        row.map((n) => n.area),
        shorterSide,
      );
      const nextWorst = worstAspectRatio(
        [...row.map((n) => n.area), candidate.area],
        shorterSide,
      );
      if (nextWorst <= currentWorst) {
        row.push(candidate);
        idx += 1;
      } else {
        break;
      }
    }

    const rowArea = row.reduce((sum, n) => sum + n.area, 0);
    const horizontalStrip = rectW >= rectH;

    if (horizontalStrip) {
      // Lay out row vertically along the left edge of width `stripW`.
      const stripW = rectH > 0 ? rowArea / rectH : 0;
      let cursorY = rectY;
      for (const node of row) {
        const cellH = stripW > 0 ? node.area / stripW : 0;
        const w = roundCoord(stripW);
        const h = roundCoord(cellH);
        cells.push(makeTreemapCell(node, roundCoord(rectX), roundCoord(cursorY), w, h));
        cursorY += cellH;
      }
      rectX += stripW;
      rectW = Math.max(0, rectW - stripW);
    } else {
      // Lay out row horizontally along the top edge of height `stripH`.
      const stripH = rectW > 0 ? rowArea / rectW : 0;
      let cursorX = rectX;
      for (const node of row) {
        const cellW = stripH > 0 ? node.area / stripH : 0;
        const w = roundCoord(cellW);
        const h = roundCoord(stripH);
        cells.push(makeTreemapCell(node, roundCoord(cursorX), roundCoord(rectY), w, h));
        cursorX += cellW;
      }
      rectY += stripH;
      rectH = Math.max(0, rectH - stripH);
    }
  }

  return cells;
}

function makeTreemapCell(
  node: NormalizedTreemapNode,
  x: number,
  y: number,
  w: number,
  h: number,
): TreemapCell {
  const minDim = Math.min(w, h);
  const area = w * h;
  const tier: 'lg' | 'md' | 'sm' =
    area >= 1200 && minDim >= 22 ? 'lg' : area >= 420 && minDim >= 13 ? 'md' : 'sm';
  return {
    id: node.id,
    label: node.label,
    fullName: node.fullName ?? node.label,
    count: node.count,
    share: node.share,
    tone: node.tone,
    x,
    y,
    w,
    h,
    tier,
  };
}

/** Input tier for a 10×10 Waffle chart. */
export interface WaffleTierInput {
  id: string;
  label: string;
  count: number;
  tone: string;
}

/** Allocated tier summary and 100-tile matrix for Waffle visualization. */
export interface WaffleAllocation {
  coreTotal: number;
  tiers: ReadonlyArray<{
    id: string;
    label: string;
    count: number;
    share: number;
    cells: number;
    tone: string;
  }>;
  cells: ReadonlyArray<{index: number; tierId: string; label: string; tone: string}>;
}

/**
 * Allocates exactly `totalCells` (default 100) across positive tiers using
 * Largest-Remainder (Hare-Niemeyer) with a 1-cell floor for every active tier.
 */
export function computeWaffleAllocation(
  inputs: readonly WaffleTierInput[],
  totalCells = 100,
): WaffleAllocation {
  const positive = inputs.filter((item) => item.count > 0);
  const coreTotal = positive.reduce((sum, item) => sum + item.count, 0);
  if (coreTotal <= 0 || positive.length === 0 || totalCells <= 0) {
    return {coreTotal: 0, tiers: [], cells: []};
  }

  const exactQuotas = positive.map((item) => (item.count / coreTotal) * totalCells);
  const counts = exactQuotas.map((q) =>
    positive.length <= totalCells ? Math.max(1, Math.floor(q)) : Math.floor(q),
  );
  let assigned = counts.reduce((s, c) => s + c, 0);

  // If 1-cell floors pushed sum above totalCells, trim from largest quotas first.
  while (assigned > totalCells) {
    let maxIdx = 0;
    for (let i = 1; i < counts.length; i += 1) {
      if (counts[i]! > counts[maxIdx]!) {
        maxIdx = i;
      }
    }
    if (counts[maxIdx]! <= 1) {
      break;
    }
    counts[maxIdx]! -= 1;
    assigned -= 1;
  }

  // Distribute remaining cells by largest fractional remainder.
  const remainders = exactQuotas
    .map((q, idx) => ({idx, rem: q - counts[idx]!}))
    .sort((a, b) => b.rem - a.rem || a.idx - b.idx);

  let rCursor = 0;
  while (assigned < totalCells && remainders.length > 0) {
    const target = remainders[rCursor % remainders.length]!;
    counts[target.idx]! += 1;
    assigned += 1;
    rCursor += 1;
  }

  const tiers = positive.map((item, idx) => ({
    id: item.id,
    label: item.label,
    count: item.count,
    share: item.count / coreTotal,
    cells: counts[idx]!,
    tone: item.tone,
  }));

  const cells: Array<{index: number; tierId: string; label: string; tone: string}> = [];
  for (const tier of tiers) {
    for (let k = 0; k < tier.cells; k += 1) {
      cells.push({
        index: cells.length,
        tierId: tier.id,
        label: tier.label,
        tone: tier.tone,
      });
    }
  }

  return {coreTotal, tiers, cells};
}

/** Single hour cell inside the 4×6 Circadian Quadrant Matrix. */
export interface CircadianHourCell {
  hour: number;
  label: string;
  rangeLabel: string;
  count: number;
  shareOfDay: number;
  vsMeanRatio: number;
  heatLevel: 0 | 1 | 2 | 3 | 4;
  isPeak: boolean;
  isInProgress: boolean;
}

/** 6-hour human rhythm quadrant row. */
export interface CircadianQuadrantRow {
  id: 'night' | 'morning' | 'afternoon' | 'evening';
  startHour: number;
  endHour: number;
  total: number;
  shareOfDay: number;
  cells: readonly CircadianHourCell[];
}

/**
 * Folds 24 hourly counts (`0..23`) into 4 circadian 6-hour quadrants with
 * 5-tier perceptual heat levels (`0..4`).
 */
export function computeCircadianMatrix(
  hours: readonly number[],
  inProgressHour: number | null = null,
): {
  total: number;
  mean: number;
  peakHour: number;
  peakValue: number;
  quadrants: readonly CircadianQuadrantRow[];
} {
  const normalized = Array.from({length: 24}, (_, h) => {
    const raw = hours[h];
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0;
  });

  let total = 0;
  let peakValue = 0;
  let peakHour = -1;
  for (let h = 0; h < 24; h += 1) {
    const c = normalized[h]!;
    total += c;
    if (c > peakValue) {
      peakValue = c;
      peakHour = h;
    }
  }
  const mean = total / 24;

  const quantize = (count: number): 0 | 1 | 2 | 3 | 4 => {
    if (count <= 0 || peakValue <= 0) {
      return 0;
    }
    const r = count / peakValue;
    if (r >= 0.82) return 4;
    if (r >= 0.55) return 3;
    if (r >= 0.28) return 2;
    return 1;
  };

  const defs: ReadonlyArray<{
    id: 'night' | 'morning' | 'afternoon' | 'evening';
    start: number;
  }> = [
    {id: 'night', start: 0},
    {id: 'morning', start: 6},
    {id: 'afternoon', start: 12},
    {id: 'evening', start: 18},
  ];

  const quadrants: CircadianQuadrantRow[] = defs.map((def) => {
    let qTotal = 0;
    const cells: CircadianHourCell[] = [];
    for (let offset = 0; offset < 6; offset += 1) {
      const h = def.start + offset;
      const count = normalized[h]!;
      qTotal += count;
      const hh = String(h).padStart(2, '0');
      cells.push({
        hour: h,
        label: `${hh}:00`,
        rangeLabel: `${hh}:00–${hh}:59`,
        count,
        shareOfDay: total > 0 ? count / total : 0,
        vsMeanRatio: mean > 0 ? count / mean : 0,
        heatLevel: quantize(count),
        isPeak: peakValue > 0 && count === peakValue,
        isInProgress: inProgressHour === h,
      });
    }
    return {
      id: def.id,
      startHour: def.start,
      endHour: def.start + 5,
      total: qTotal,
      shareOfDay: total > 0 ? qTotal / total : 0,
      cells,
    };
  });

  return {total, mean, peakHour, peakValue, quadrants};
}

/** Input datum for a Nightingale Polar Rose chart. */
export interface PolarRoseInput {
  id: string;
  label: string;
  fullName: string;
  count: number;
  tone: string;
}

/** Output petal geometry for a Nightingale Polar Rose chart. */
export interface PolarRosePetal {
  id: string;
  label: string;
  fullName: string;
  count: number;
  share: number;
  tone: string;
  outerRadius: number;
  pathD: string;
}

/**
 * Computes equal-angle area-proportional Nightingale Polar Rose petals
 * centered at `(cx, cy)` with crisp angular separation and zero text overlap.
 */
export function computePolarRose(
  items: readonly PolarRoseInput[],
  options: {
    maxPetals?: number;
    otherLabel?: string;
    otherFullName?: string;
    cx?: number;
    cy?: number;
    rInner?: number;
    rMax?: number;
    gapDeg?: number;
  } = {},
): {total: number; rings: readonly number[]; petals: PolarRosePetal[]} {
  const maxPetals = Math.max(3, options.maxPetals ?? 6);
  const cx = options.cx ?? 84;
  const cy = options.cy ?? 84;
  const rInner = options.rInner ?? 21;
  const rMax = options.rMax ?? 75;
  const gapDeg = options.gapDeg ?? 3.2;

  const positive = items
    .filter((item) => item.count > 0)
    .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const total = positive.reduce((sum, item) => sum + item.count, 0);
  if (total <= 0 || positive.length === 0) {
    return {total: 0, rings: [], petals: []};
  }

  let groups: PolarRoseInput[];
  if (positive.length <= maxPetals) {
    groups = [...positive];
  } else {
    const head = positive.slice(0, maxPetals - 1);
    const tailSum = positive.slice(maxPetals - 1).reduce((s, i) => s + i.count, 0);
    groups = [
      ...head,
      {
        id: '__other__',
        label: options.otherLabel ?? 'other.',
        fullName: options.otherFullName ?? 'Other',
        count: tailSum,
        tone: 'slate',
      },
    ];
  }

  const maxCount = groups[0]!.count;
  const stepDeg = 360 / groups.length;
  const effectiveGap = groups.length > 1 ? Math.min(gapDeg, stepDeg * 0.22) : 0;

  const petals: PolarRosePetal[] = groups.map((g, idx) => {
    const share = g.count / total;
    // Area of annular sector is proportional to (R^2 - rInner^2); add gentle floor so tail petals stay clickable.
    const areaRatio = maxCount > 0 ? g.count / maxCount : 0;
    const radialNorm = Math.max(0.24, Math.pow(areaRatio, 0.46));
    const rOuter = roundCoord(rInner + (rMax - rInner) * radialNorm);
    const startDeg = idx * stepDeg + effectiveGap / 2;
    const endDeg = (idx + 1) * stepDeg - effectiveGap / 2;
    const pathD =
      groups.length === 1
        ? buildAnnularSectorPath(cx, cy, rOuter, rInner, 0, 359.6)
        : buildAnnularSectorPath(cx, cy, rOuter, rInner, startDeg, endDeg);

    return {
      ...g,
      share,
      outerRadius: rOuter,
      pathD,
    };
  });

  const rings = [
    roundCoord(rInner + (rMax - rInner) * 0.36),
    roundCoord(rInner + (rMax - rInner) * 0.68),
    rMax,
  ];

  return {total, rings, petals};
}
