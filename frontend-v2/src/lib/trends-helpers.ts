import type {
  OverviewStrategicPattern,
  TimelineNode,
  TrendRecord,
} from "./api";

export interface OverviewPatternCardItem {
  id: string;
  cluster_id: string | null;
  tag: string;
  title: string;
  description: string;
  related_events_count: number;
  competitors_count: number;
  companies: string[];
  momentumLabel: string | null;
  velocityVector: [number, number, number] | null;
  growthPct: number | null;
}

function computePatternVectorGrowthPct(
  vector: [number, number, number] | null
): number | null {
  if (!vector) return null;
  const w2 = Number(vector[0]) || 0;
  const w1 = Number(vector[1]) || 0;
  const w0 = Number(vector[2]) || 0;
  const prev = w2 > 0 ? w2 : w1;
  const curr = w0 > 0 ? w0 : w1;
  if (prev === 0) return curr > 0 ? 100 : null;
  return Math.round(((curr - prev) / prev) * 100);
}

/**
 * Deduplicate swimlane timeline nodes by normalized (title, YYYY-MM-DD date)
 * and sort chronologically. Preserves the first occurrence when duplicates
 * appear in the same company lane.
 */
export function deduplicateTimelineNodes(nodes: TimelineNode[]): TimelineNode[] {
  const seen = new Set<string>();
  const unique: TimelineNode[] = [];

  const sorted = [...(nodes || [])].sort(
    (a, b) =>
      new Date(a.published_at || 0).getTime() -
      new Date(b.published_at || 0).getTime()
  );

  for (const node of sorted) {
    const normTitle = String(node.title || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
    const normDate = String(node.published_at || "").slice(0, 10);
    const key = `${normTitle}::${normDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(node);
  }

  return unique;
}

/**
 * Build up to 5 Overview pattern cards from live `TrendRecord[]` (preserving
 * real 3-week velocity vectors, momentum labels, and cluster_id deep-links),
 * falling back to `fallbackPatterns` when `trends` is empty.
 */
export function buildOverviewPatterns(
  trends: TrendRecord[],
  fallbackPatterns: OverviewStrategicPattern[]
): OverviewPatternCardItem[] {
  const fromTrends: OverviewPatternCardItem[] = (trends || []).slice(0, 5).map((t) => {
    const companies = t.companies_involved || [];
    const categoryLabel = t.primary_category || "Market Trend";
    const companiesPreview =
      companies.length > 0
        ? `Active across ${companies.slice(0, 4).join(", ")}${companies.length > 4 ? ` +${companies.length - 4} more` : ""
        }.`
        : "";
    const vector =
      Array.isArray(t.momentum?.vector) && t.momentum.vector.length === 3
        ? ([
          Number(t.momentum.vector[0]) || 0,
          Number(t.momentum.vector[1]) || 0,
          Number(t.momentum.vector[2]) || 0,
        ] as [number, number, number])
        : null;

    return {
      id: t.cluster_id,
      cluster_id: t.cluster_id,
      tag: categoryLabel,
      title: t.representative_title || t.trend_name || "Emerging Market Trend",
      description: companiesPreview,
      related_events_count:
        t.raw_event_count || t.distinct_story_count || 1,
      competitors_count: companies.length || 1,
      companies,
      momentumLabel: t.momentum?.label || null,
      velocityVector: vector,
      growthPct: computePatternVectorGrowthPct(vector),
    };
  });

  if (fromTrends.length >= 3) {
    return fromTrends;
  }

  const fromFallback: OverviewPatternCardItem[] = (fallbackPatterns || []).slice(0, 5).map((p, idx) => {
    const rawVec = p.velocity_vector;
    const vector =
      Array.isArray(rawVec) && rawVec.length === 3
        ? ([
          Number(rawVec[0]) || 0,
          Number(rawVec[1]) || 0,
          Number(rawVec[2]) || 0,
        ] as [number, number, number])
        : null;
    return {
      id: p.id || `pattern-${idx}`,
      cluster_id: p.cluster_id ?? null,
      tag: p.tag || "Rising Trend",
      title: p.title,
      description: p.description || "",
      related_events_count: p.related_events_count || 1,
      competitors_count: p.competitors_count || p.companies?.length || 1,
      companies: p.companies || [],
      momentumLabel: p.momentum_label ?? null,
      velocityVector: vector,
      growthPct: computePatternVectorGrowthPct(vector),
    };
  });

  if (fromTrends.length === 0) {
    return fromFallback;
  }

  const seen = new Set(fromTrends.map((t) => t.title.trim().toLowerCase()));
  const merged = [...fromTrends];
  for (const fb of fromFallback) {
    if (!seen.has(fb.title.trim().toLowerCase())) {
      merged.push(fb);
      seen.add(fb.title.trim().toLowerCase());
    }
    if (merged.length >= 5) break;
  }
  return merged;
}

export interface VelocitySparklineGeometry {
  linePoints: string;
  areaPath: string;
  coords: Array<{ x: number; y: number; value: number; label: string }>;
  maxVal: number;
}

/**
 * Compute SVG polyline/area coordinates for a 3-week velocity vector
 * `[2w_ago, 1w_ago, current_week]`.
 */
export function buildVelocitySparkline(
  vector: [number, number, number],
  width = 360,
  height = 84
): VelocitySparklineGeometry {
  const padX = 18;
  const padTop = 12;
  const padBottom = 10;
  const usableW = Math.max(width - padX * 2, 1);
  const usableH = Math.max(height - padTop - padBottom, 1);
  const maxVal = Math.max(...vector, 1);
  const labels = ["2w ago", "1w ago", "Now"];

  const coords = vector.map((val, idx) => {
    const x = Math.round(padX + (idx / 2) * usableW);
    const ratio = Math.max(0, val) / maxVal;
    const y = Math.round(padTop + usableH - ratio * usableH);
    return { x, y, value: val, label: labels[idx] };
  });

  const linePoints = coords.map((c) => `${c.x},${c.y}`).join(" ");
  const baselineY = height - padBottom;
  const areaPath = `M${coords[0].x},${baselineY} L${coords
    .map((c) => `${c.x},${c.y}`)
    .join(" L")} L${coords[2].x},${baselineY} Z`;

  return { linePoints, areaPath, coords, maxVal };
}

export interface MomentumTheme {
  label: string;
  plainDescription: string;
  fill: string;
  stroke: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
}

const MOMENTUM_THEMES: Record<string, MomentumTheme> = {
  surging: {
    label: "Surging",
    plainDescription: "Rapid acceleration in recent coverage across competitors.",
    fill: "rgba(16, 185, 129, 0.78)",
    stroke: "#059669",
    badgeBg: "bg-emerald-50",
    badgeText: "text-emerald-700",
    badgeBorder: "border-emerald-200",
  },
  building: {
    label: "Building",
    plainDescription: "Steadily gaining momentum week-over-week.",
    fill: "rgba(91, 79, 233, 0.78)",
    stroke: "#4338ca",
    badgeBg: "bg-indigo-50",
    badgeText: "text-[#5b4fe9]",
    badgeBorder: "border-indigo-200",
  },
  fading: {
    label: "Fading",
    plainDescription: "Previously active wave that is now cooling down.",
    fill: "rgba(245, 158, 11, 0.78)",
    stroke: "#d97706",
    badgeBg: "bg-amber-50",
    badgeText: "text-amber-700",
    badgeBorder: "border-amber-200",
  },
  stable: {
    label: "Stable",
    plainDescription: "Consistent baseline activity across the window.",
    fill: "rgba(14, 165, 233, 0.78)",
    stroke: "#0284c7",
    badgeBg: "bg-sky-50",
    badgeText: "text-sky-700",
    badgeBorder: "border-sky-200",
  },
  transient: {
    label: "Transient",
    plainDescription: "Early or single-burst signal worth watching.",
    fill: "rgba(168, 85, 247, 0.75)",
    stroke: "#7e22ce",
    badgeBg: "bg-purple-50",
    badgeText: "text-purple-700",
    badgeBorder: "border-purple-200",
  },
};

export function getMomentumTheme(label?: string | null): MomentumTheme {
  const norm = String(label || "transient").toLowerCase();
  return MOMENTUM_THEMES[norm] || MOMENTUM_THEMES.transient;
}

export interface TrendBubblePoint {
  clusterId: string;
  title: string;
  category: string;
  momentumKey: string;
  theme: MomentumTheme;
  companies: string[];
  breadth: number;
  storyCount: number;
  rawEvents: number;
  relevancePct: number;
  vector: [number, number, number];
  /** Normalized 0..100 chart coordinates */
  cxPct: number;
  cyPct: number;
  radiusPx: number;
}

/**
 * Map live `TrendRecord[]` into positioned bubble points for the
 * Strategic Trend Bubble Matrix (X = Competitor Breadth, Y = Story Volume,
 * Size = Relevance Score) with deterministic collision-easing jitter.
 */
export function buildTrendBubblePoints(trends: TrendRecord[]): TrendBubblePoint[] {
  if (!trends || trends.length === 0) return [];
  const items = trends.slice(0, 20);
  const maxBreadth = Math.max(...items.map((t) => Math.max(t.companies_involved?.length || 1, 1)), 2);
  const maxStories = Math.max(...items.map((t) => Math.max(t.distinct_story_count || 1, 1)), 2);

  const points: TrendBubblePoint[] = items.map((t, idx) => {
    const breadth = Math.max(t.companies_involved?.length || 1, 1);
    const storyCount = Math.max(t.distinct_story_count || 1, 1);
    const relevancePct = Math.round((t.relevance_score || 0.5) * 100);
    const momentumKey = String(t.momentum?.label || "transient").toLowerCase();

    const baseX = 14 + ((breadth - 1) / Math.max(maxBreadth - 1, 1)) * 72;
    const baseY = 84 - (storyCount / maxStories) * 68;
    const angle = (idx * 2.39996) % (Math.PI * 2);
    const offset = 2.5 + (idx % 4) * 1.8;

    const cxPct = Math.max(10, Math.min(90, baseX + Math.cos(angle) * offset));
    const cyPct = Math.max(14, Math.min(86, baseY + Math.sin(angle) * offset));
    const radiusPx = Math.round(14 + Math.min(1, Math.max(0.2, t.relevance_score || 0.5)) * 14);

    const vector: [number, number, number] =
      Array.isArray(t.momentum?.vector) && t.momentum.vector.length === 3
        ? [
          Number(t.momentum.vector[0]) || 0,
          Number(t.momentum.vector[1]) || 0,
          Number(t.momentum.vector[2]) || 0,
        ]
        : [0, 0, storyCount];

    return {
      clusterId: t.cluster_id,
      title: t.representative_title || t.trend_name || t.cluster_id,
      category: t.primary_category || "Market Trend",
      momentumKey,
      theme: getMomentumTheme(momentumKey),
      companies: t.companies_involved || [],
      breadth,
      storyCount,
      rawEvents: t.raw_event_count || storyCount,
      relevancePct,
      vector,
      cxPct,
      cyPct,
      radiusPx,
    };
  });

  // Deterministic pairwise repulsion so bubbles never pile on top of each other
  for (let iter = 0; iter < 50; iter++) {
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i];
        const b = points[j];
        const dx = b.cxPct - a.cxPct;
        const dy = b.cyPct - a.cyPct;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = (a.radiusPx + b.radiusPx) * 0.34 + 3;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.5;
          const ux = dx / dist;
          const uy = dy / dist;
          a.cxPct = Math.max(10, Math.min(90, a.cxPct - ux * push));
          a.cyPct = Math.max(14, Math.min(86, a.cyPct - uy * push));
          b.cxPct = Math.max(10, Math.min(90, b.cxPct + ux * push));
          b.cyPct = Math.max(14, Math.min(86, b.cyPct + uy * push));
        }
      }
    }
  }

  for (const p of points) {
    p.cxPct = Number(p.cxPct.toFixed(1));
    p.cyPct = Number(p.cyPct.toFixed(1));
  }

  return points;
}

export interface VelocityHeatmapRow {
  clusterId: string;
  title: string;
  category: string;
  momentumKey: string;
  theme: MomentumTheme;
  companiesCount: number;
  companies: string[];
  cells: Array<{
    label: string;
    value: number;
    intensity: number;
    isPeak: boolean;
  }>;
  totalVelocity: number;
}

/**
 * Build up to 6 rows for the Storyline Velocity Heatmap (`W-2`, `W-1`, `Current`),
 * normalized against the global peak cell so color saturation is meaningful.
 */
export function buildVelocityHeatmapRows(trends: TrendRecord[]): VelocityHeatmapRow[] {
  if (!trends || trends.length === 0) return [];
  const momentumRank: Record<string, number> = {
    surging: 4,
    building: 3,
    stable: 2,
    fading: 1,
    transient: 0,
  };
  const top = [...trends]
    .sort((a, b) => {
      const rA = momentumRank[String(a.momentum?.label || "").toLowerCase()] ?? 0;
      const rB = momentumRank[String(b.momentum?.label || "").toLowerCase()] ?? 0;
      if (rB >= 3 || rA >= 3) {
        if (rB !== rA) return rB - rA;
      }
      const sumA = (a.momentum?.vector || []).reduce((s, v) => s + (v || 0), 0);
      const sumB = (b.momentum?.vector || []).reduce((s, v) => s + (v || 0), 0);
      return sumB - sumA || b.distinct_story_count - a.distinct_story_count;
    })
    .slice(0, 6);

  const globalMax = Math.max(
    ...top.flatMap((t) => (t.momentum?.vector || [0, 0, 0]).map((v) => Number(v) || 0)),
    1
  );
  const colLabels = ["2 Wks Ago", "1 Wk Ago", "Current"];

  return top.map((t) => {
    const vec =
      Array.isArray(t.momentum?.vector) && t.momentum.vector.length === 3
        ? t.momentum.vector.map((v) => Number(v) || 0)
        : [0, 0, t.distinct_story_count || 0];
    const rowMax = Math.max(...vec, 0);
    const momentumKey = String(t.momentum?.label || "transient").toLowerCase();

    return {
      clusterId: t.cluster_id,
      title: t.representative_title || t.trend_name || t.cluster_id,
      category: t.primary_category || "Market Trend",
      momentumKey,
      theme: getMomentumTheme(momentumKey),
      companiesCount: t.companies_involved?.length || 0,
      companies: t.companies_involved || [],
      cells: vec.map((val, idx) => ({
        label: colLabels[idx],
        value: val,
        intensity: val <= 0 ? 0 : Math.max(0.18, Math.min(1, val / globalMax)),
        isPeak: val > 0 && val === rowMax,
      })),
      totalVelocity: vec.reduce((s, v) => s + v, 0),
    };
  });
}

/**
 * Pick the highest-priority breakout/cross-company storyline dynamically.
 */
export function pickTopBreakoutTrend(trends: TrendRecord[]): TrendRecord | null {
  if (!trends || trends.length === 0) return null;
  const rank: Record<string, number> = {
    surging: 5,
    building: 4,
    stable: 3,
    fading: 2,
    transient: 1,
  };
  return [...trends].sort((a, b) => {
    const rA = rank[String(a.momentum?.label || "").toLowerCase()] || 0;
    const rB = rank[String(b.momentum?.label || "").toLowerCase()] || 0;
    if (rB !== rA) return rB - rA;
    const crossA = a.cluster_type === "cross_company_trend" ? 1 : 0;
    const crossB = b.cluster_type === "cross_company_trend" ? 1 : 0;
    if (crossB !== crossA) return crossB - crossA;
    return (b.distinct_story_count || 0) - (a.distinct_story_count || 0);
  })[0];
}
