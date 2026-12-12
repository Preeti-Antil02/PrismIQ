import type {
  ConsolidatedEventRecord,
  TrackedCompany,
  TrendRecord,
} from "./api";

export type DateRangeKey = "1m" | "3m" | "6m" | "1y" | "all";

export interface ExtractedTheme {
  id: string;
  label: string;
  keywords: string[];
  totalSignals: number;
  growthPct: number | null;
  color: string;
}

export interface StreamBucketPoint {
  bucketKey: string;
  label: string;
  countsByTheme: Record<string, number>;
}

export interface StreamEventCallout {
  eventId: string;
  company: string;
  title: string;
  dateLabel: string;
  bucketIndex: number;
  bucketLabel: string;
  yValue: number;
  event: ConsolidatedEventRecord;
}

export interface MomentumLeader {
  rank: number;
  company: string;
  totalSignals: number;
  growthPct: number | null;
  sparkline: number[];
}

export interface HeatmapCell {
  company: string;
  themeId: string;
  themeLabel: string;
  count: number;
  pct: number;
  events: ConsolidatedEventRecord[];
}

export interface HeatmapMatrixData {
  companies: string[];
  themes: ExtractedTheme[];
  rows: Array<{
    company: string;
    totalSignals: number;
    cells: HeatmapCell[];
  }>;
  maxCellCount: number;
}

export interface SignificantTimelineEvent {
  eventId: string;
  company: string;
  title: string;
  dateIso: string;
  dateLabel: string;
  positionPct: number;
  corroborationCount: number;
  event: ConsolidatedEventRecord;
}

export const THEME_COLORS = [
  "#6366f1", // Violet / Indigo
  "#38bdf8", // Sky Blue
  "#2dd4bf", // Mint Teal
  "#fbbf24", // Warm Amber
  "#f472b6", // Soft Rose
];

/**
 * General, domain-agnostic strategic topic taxonomies used when cluster
 * `primary_category` is uniform (e.g. all "Technology"). Only themes with real
 * matching signals/trends in the active workspace are emitted.
 */
const GENERAL_TOPIC_BUCKETS: Array<{
  id: string;
  label: string;
  keywords: string[];
}> = [
  {
    id: "topic:product_launches",
    label: "Product & Releases",
    keywords: [
      "launch",
      "launches",
      "release",
      "released",
      "model",
      "models",
      "gpt",
      "claude",
      "gemini",
      "llama",
      "mistral",
      "feature",
      "platform",
      "multimodal",
      "benchmark",
      "update",
      "version",
      "app",
      "checkout",
      "expand",
      "expands",
      "expansion",
      "regional",
      "rollout",
      "unveil",
      "unveils",
      "ship",
      "ships",
    ],
  },
  {
    id: "topic:agents_dev",
    label: "Agents & Dev Tools",
    keywords: [
      "agent",
      "agents",
      "agentic",
      "coding",
      "code",
      "codex",
      "github",
      "sdk",
      "api",
      "developer",
      "workflow",
      "workflows",
      "skill",
      "skills",
      "automation",
      "rag",
      "retrieval",
      "search",
      "open-source",
      "issue",
      "pull",
    ],
  },
  {
    id: "topic:safety_governance",
    label: "Safety & Governance",
    keywords: [
      "safety",
      "security",
      "hack",
      "risk",
      "catastrophe",
      "rogue",
      "alignment",
      "policy",
      "regulation",
      "compliance",
      "privacy",
      "trust",
      "governance",
      "guardrail",
      "red-team",
      "peril",
      "control",
      "lawsuit",
    ],
  },
  {
    id: "topic:alliances_research",
    label: "Alliances & Research",
    keywords: [
      "partner",
      "partnership",
      "partnerships",
      "cern",
      "science",
      "research",
      "paper",
      "arxiv",
      "lab",
      "acquire",
      "acquisition",
      "collaboration",
      "alliance",
      "joint",
      "university",
    ],
  },
  {
    id: "topic:pricing_capital",
    label: "Pricing, Capital & GTM",
    keywords: [
      "ipo",
      "funding",
      "valuation",
      "pricing",
      "price",
      "cost",
      "commission",
      "margin",
      "revenue",
      "enterprise",
      "adoption",
      "market",
      "deal",
      "lending",
      "monetization",
      "pitch",
      "seller",
      "sale",
      "discount",
      "discounts",
      "festive",
      "logistics",
      "delivery",
      "commerce",
      "retail",
      "shoppers",
      "marketplace",
    ],
  },
];

const KEYWORD_REGEX_CACHE = new Map<string, RegExp>();

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scoreKeywords(text: string, keywords: string[]): number {
  let score = 0;
  for (const kw of keywords) {
    const k = kw.trim().toLowerCase();
    if (!k) continue;
    let rx = KEYWORD_REGEX_CACHE.get(k);
    if (!rx) {
      rx = new RegExp(`\\b${escapeRegex(k)}\\b`, "i");
      KEYWORD_REGEX_CACHE.set(k, rx);
    }
    if (rx.test(text)) score += 1;
  }
  return score;
}

function pickPreferredCompanyDisplay(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  const aHasUpper = /[A-Z]/.test(a);
  const bHasUpper = /[A-Z]/.test(b);
  if (aHasUpper !== bHasUpper) return aHasUpper ? a : b;
  return a;
}

/**
 * Deduplicate competitor/company names case-insensitively while preferring
 * capitalized/mixed-case display casing (e.g. "Meesho" over "meesho").
 */
export function dedupeCompanyNames(names: string[]): string[] {
  const byKey = new Map<string, string>();
  for (const raw of names || []) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    const prev = byKey.get(key);
    byKey.set(key, prev ? pickPreferredCompanyDisplay(prev, clean) : clean);
  }
  return Array.from(byKey.values()).sort((a, b) => a.localeCompare(b));
}

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "over",
  "amid",
  "new",
  "its",
  "are",
  "was",
  "were",
  "how",
  "why",
  "what",
  "their",
  "about",
  "after",
  "before",
]);

export function getEventTimestampMs(ev: {
  published_at?: string;
  published_timestamp?: string;
  latest_detected_at?: string;
  first_detected_at?: string;
}): number {
  const raw =
    ev.published_at ||
    ev.published_timestamp ||
    ev.latest_detected_at ||
    ev.first_detected_at ||
    "";
  const ts = Date.parse(raw);
  return Number.isFinite(ts) ? ts : 0;
}

export function filterEventsByWindow(
  events: ConsolidatedEventRecord[],
  range: DateRangeKey,
  companyFilter: string = "all",
  referenceNowMs?: number
): ConsolidatedEventRecord[] {
  const list = (events || []).filter((ev) => {
    if (companyFilter !== "all") {
      if (
        String(ev.company_name || "").toLowerCase() !==
        companyFilter.toLowerCase()
      ) {
        return false;
      }
    }
    return true;
  });

  if (range === "all" || list.length === 0) return list;

  const maxEventTs = Math.max(...list.map(getEventTimestampMs), 0);
  const anchorMs = referenceNowMs ?? Math.max(Date.now(), maxEventTs);
  const days =
    range === "1m" ? 30 : range === "3m" ? 90 : range === "1y" ? 365 : 180;
  const cutoffMs = anchorMs - days * 86_400_000;

  return list.filter((ev) => {
    const ts = getEventTimestampMs(ev);
    return ts === 0 || ts >= cutoffMs;
  });
}

export function filterTrendsByCompany(
  trends: TrendRecord[],
  companyFilter: string = "all"
): TrendRecord[] {
  if (companyFilter === "all") return trends || [];
  const target = companyFilter.toLowerCase();
  return (trends || []).filter((t) =>
    (t.companies_involved || []).some((c) => c.toLowerCase() === target)
  );
}

function extractKeywordsFromText(text: string): string[] {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
}

function compactThemeLabel(raw: string): string {
  const clean = String(raw || "").trim();
  if (!clean) return "Market Trend";
  if (clean.length <= 24) return clean;
  const words = clean.split(/\s+/);
  let out = "";
  for (const w of words) {
    if ((out + " " + w).trim().length > 22) break;
    out = (out + " " + w).trim();
  }
  return out || `${clean.slice(0, 21)}…`;
}

/**
 * Compute real period-over-period growth % from a 3-week velocity vector
 * `[w2, w1, w0]`. Never substitutes `w1` for `w0` when `w0 === 0`, so a
 * fading trend (`[4, 27, 0]`) accurately reflects `-100%` instead of `+575%`.
 */
export function computeVectorGrowthPct(
  vector?: [number, number, number] | number[] | null
): number | null {
  if (!Array.isArray(vector) || vector.length < 3) return null;
  const w2 = Number(vector[0]) || 0;
  const w1 = Number(vector[1]) || 0;
  const w0 = Number(vector[2]) || 0;

  const prev = w1 > 0 ? w1 : w2;
  if (prev === 0) {
    return w0 > 0 ? null : 0;
  }
  return Math.round(((w0 - prev) / prev) * 100);
}

/**
 * Extract up to 5 clean, distinct market themes from `trends` and `events`.
 * - If `trends` already has >= 3 distinct non-generic `primary_category` values, use those.
 * - Otherwise classify `events` and `trends` into clean general strategic topic buckets
 *   (emitting only topics that have real matching items in the workspace).
 */
export function extractWorkspaceThemes(
  trends: TrendRecord[],
  events: ConsolidatedEventRecord[]
): ExtractedTheme[] {
  const validTrends = trends || [];
  const validEvents = events || [];
  const genericCats = new Set(["technology", "general", "other", ""]);
  const specificCats = new Set<string>();

  for (const t of validTrends) {
    const cat = String(t.primary_category || "").trim();
    if (cat && !genericCats.has(cat.toLowerCase())) {
      specificCats.add(cat);
    }
  }

  if (specificCats.size >= 3) {
    const byCat = new Map<string, TrendRecord[]>();
    for (const t of validTrends) {
      const cat = String(t.primary_category || "Market Trends").trim();
      const arr = byCat.get(cat) || [];
      arr.push(t);
      byCat.set(cat, arr);
    }
    const companyTokens = new Set(
      validTrends.flatMap((tr) =>
        (tr.companies_involved || []).flatMap((c) => extractKeywordsFromText(c))
      )
    );
    return Array.from(byCat.entries())
      .map(([cat, list]) => {
        const total = list.reduce(
          (s, t) => s + (t.raw_event_count || t.distinct_story_count || 1),
          0
        );
        const kws = Array.from(
          new Set(
            list.flatMap((t) => [
              ...extractKeywordsFromText(cat),
              ...extractKeywordsFromText(t.representative_title || t.trend_name),
            ])
          )
        )
          .filter((w) => !companyTokens.has(w))
          .slice(0, 12);
        return {
          id: `cat:${cat.toLowerCase()}`,
          label: compactThemeLabel(cat),
          keywords: kws,
          totalSignals: total,
          growthPct: null as number | null,
          color: THEME_COLORS[0],
        };
      })
      .sort((a, b) => b.totalSignals - a.totalSignals)
      .slice(0, 5)
      .map((item, idx) => ({
        ...item,
        color: THEME_COLORS[idx % THEME_COLORS.length],
      }));
  }

  // Classify events & trends into clean strategic topic buckets
  const bucketTotals = new Map<string, number>();
  for (const b of GENERAL_TOPIC_BUCKETS) {
    bucketTotals.set(b.id, 0);
  }

  for (const ev of validEvents) {
    const text = `${ev.title || ""} ${ev.event_summary || ""} ${(ev.contributing_sources || []).join(" ")}`.toLowerCase();
    let bestId = GENERAL_TOPIC_BUCKETS[0].id;
    let bestScore = 0;
    for (const b of GENERAL_TOPIC_BUCKETS) {
      const score = scoreKeywords(text, b.keywords);
      if (score > bestScore) {
        bestScore = score;
        bestId = b.id;
      }
    }
    if (bestScore > 0) {
      bucketTotals.set(
        bestId,
        (bucketTotals.get(bestId) || 0) + Math.max(1, ev.corroboration_count || 1)
      );
    }
  }

  for (const t of validTrends) {
    const text = `${t.representative_title || ""} ${t.trend_name || ""}`.toLowerCase();
    let bestId = GENERAL_TOPIC_BUCKETS[0].id;
    let bestScore = 0;
    for (const b of GENERAL_TOPIC_BUCKETS) {
      const score = scoreKeywords(text, b.keywords);
      if (score > bestScore) {
        bestScore = score;
        bestId = b.id;
      }
    }
    if (bestScore > 0) {
      bucketTotals.set(
        bestId,
        (bucketTotals.get(bestId) || 0) + (t.raw_event_count || t.distinct_story_count || 1)
      );
    }
  }

  const populated = GENERAL_TOPIC_BUCKETS.map((b) => ({
    id: b.id,
    label: b.label,
    keywords: b.keywords,
    totalSignals: bucketTotals.get(b.id) || 0,
    growthPct: null as number | null,
    color: THEME_COLORS[0],
  }))
    .filter((b) => b.totalSignals > 0)
    .sort((a, b) => b.totalSignals - a.totalSignals)
    .slice(0, 5)
    .map((b, idx) => ({
      ...b,
      color: THEME_COLORS[idx % THEME_COLORS.length],
    }));

  if (populated.length > 0) {
    return populated;
  }

  // Final fallback for unusual domains: use distinct trend names without company tokens
  return validTrends.slice(0, 5).map((t, idx) => ({
    id: t.cluster_id,
    label: compactThemeLabel(t.trend_name || t.representative_title || t.cluster_id),
    keywords: extractKeywordsFromText(t.representative_title || t.trend_name),
    totalSignals: t.raw_event_count || t.distinct_story_count || 1,
    growthPct: computeVectorGrowthPct(t.momentum?.vector),
    color: THEME_COLORS[idx % THEME_COLORS.length],
  }));
}

export function matchEventToTheme(
  ev: ConsolidatedEventRecord,
  themes: ExtractedTheme[]
): ExtractedTheme | null {
  if (!themes || themes.length === 0) return null;
  const text = `${ev.title || ""} ${ev.event_summary || ""} ${(ev.contributing_sources || []).join(" ")}`.toLowerCase();
  let best: ExtractedTheme | null = null;
  let bestScore = 0;

  for (const th of themes) {
    const score = scoreKeywords(text, th.keywords);
    if (score > bestScore) {
      bestScore = score;
      best = th;
    }
  }

  return best || themes[0];
}

function formatDayKey(tsMs: number): string {
  return new Date(tsMs).toISOString().slice(0, 10);
}

function formatDayLabel(tsMs: number): string {
  return new Date(tsMs).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function formatMonthKey(tsMs: number): string {
  const d = new Date(tsMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabel(tsMs: number): string {
  return new Date(tsMs).toLocaleDateString("en-US", {
    month: "short",
    timeZone: "UTC",
  });
}

function formatWeekKey(tsMs: number): string {
  const d = new Date(tsMs);
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - d.getUTCDay()));
  return start.toISOString().slice(0, 10);
}

/**
 * Build chronological streamgraph buckets + company event callouts from real `events`.
 * Automatically picks monthly, weekly, or daily buckets based on the actual
 * timestamp spread so sparse/dense ingestion windows don't collapse into 1 cliff.
 */
export function buildEmergingTrendsSeries(
  events: ConsolidatedEventRecord[],
  themes: ExtractedTheme[],
  range: DateRangeKey
): {
  buckets: StreamBucketPoint[];
  themesWithGrowth: ExtractedTheme[];
  callouts: StreamEventCallout[];
} {
  if (themes.length === 0) {
    return { buckets: [], themesWithGrowth: [], callouts: [] };
  }

  const datedEvents = (events || []).filter((e) => getEventTimestampMs(e) > 0);
  const timestamps = datedEvents.map(getEventTimestampMs);
  const minTs = timestamps.length > 0 ? Math.min(...timestamps) : Date.now() - 150 * 86_400_000;
  const maxTs = timestamps.length > 0 ? Math.max(...timestamps) : Date.now();
  const spanDays = (maxTs - minTs) / 86_400_000;

  // Check if >= 75% of events fall in a single week -> switch to daily buckets for readable spread
  const weekCounts = new Map<string, number>();
  for (const ts of timestamps) {
    const wk = formatWeekKey(ts);
    weekCounts.set(wk, (weekCounts.get(wk) || 0) + 1);
  }
  const maxWeekShare =
    timestamps.length > 0
      ? Math.max(...weekCounts.values()) / timestamps.length
      : 0;

  const granularity: "day" | "week" | "month" =
    spanDays <= 14 || maxWeekShare >= 0.75
      ? "day"
      : range === "1m" || spanDays <= 60
      ? "week"
      : "month";

  const bucketMap = new Map<string, StreamBucketPoint>();

  if (granularity === "day") {
    // Emit buckets only on active days (plus up to 10 evenly-covered span days) so the curve flows clearly
    const uniqueDays = Array.from(new Set(timestamps.map(formatDayKey))).sort();
    for (const dayStr of uniqueDays) {
      const ts = Date.parse(`${dayStr}T00:00:00Z`);
      bucketMap.set(dayStr, {
        bucketKey: dayStr,
        label: formatDayLabel(ts),
        countsByTheme: Object.fromEntries(themes.map((t) => [t.id, 0])),
      });
    }
  } else if (granularity === "week") {
    for (let ts = minTs; ts <= maxTs + 86_400_000; ts += 7 * 86_400_000) {
      const key = formatWeekKey(ts);
      if (!bucketMap.has(key)) {
        bucketMap.set(key, {
          bucketKey: key,
          label: formatDayLabel(Date.parse(`${key}T00:00:00Z`)),
          countsByTheme: Object.fromEntries(themes.map((t) => [t.id, 0])),
        });
      }
    }
  } else {
    const startD = new Date(minTs);
    const endD = new Date(maxTs);
    let y = startD.getUTCFullYear();
    let m = startD.getUTCMonth();
    const endY = endD.getUTCFullYear();
    const endM = endD.getUTCMonth();
    let guard = 0;
    while ((y < endY || (y === endY && m <= endM)) && guard < 18) {
      const ts = Date.UTC(y, m, 1);
      const key = formatMonthKey(ts);
      bucketMap.set(key, {
        bucketKey: key,
        label: formatMonthLabel(ts),
        countsByTheme: Object.fromEntries(themes.map((t) => [t.id, 0])),
      });
      m += 1;
      if (m > 11) {
        m = 0;
        y += 1;
      }
      guard += 1;
    }
  }

  const sortedBucketKeys = Array.from(bucketMap.keys()).sort();
  const eventToBucketIdx = new Map<string, number>();

  for (const ev of datedEvents) {
    const ts = getEventTimestampMs(ev);
    const key =
      granularity === "day"
        ? formatDayKey(ts)
        : granularity === "week"
        ? formatWeekKey(ts)
        : formatMonthKey(ts);
    const pt = bucketMap.get(key);
    if (!pt) continue;
    const matched = matchEventToTheme(ev, themes);
    if (!matched) continue;
    const weight = Math.max(1, ev.corroboration_count || 1);
    pt.countsByTheme[matched.id] = (pt.countsByTheme[matched.id] || 0) + weight;
    eventToBucketIdx.set(ev.event_id, sortedBucketKeys.indexOf(key));
  }

  const buckets = sortedBucketKeys.map((k) => bucketMap.get(k)!);

  const mid = Math.max(1, Math.floor(buckets.length / 2));
  const themesWithGrowth = themes.map((th) => {
    const firstHalf = buckets
      .slice(0, mid)
      .reduce((s, b) => s + (b.countsByTheme[th.id] || 0), 0);
    const secondHalf = buckets
      .slice(mid)
      .reduce((s, b) => s + (b.countsByTheme[th.id] || 0), 0);
    const total = firstHalf + secondHalf;
    let growthPct: number | null = th.growthPct;
    if (total > 0) {
      if (firstHalf > 0) {
        growthPct = Math.round(((secondHalf - firstHalf) / firstHalf) * 100);
      } else {
        growthPct = null; // New in latest half — don't invent a baseline %
      }
    }
    return {
      ...th,
      totalSignals: total > 0 ? total : th.totalSignals,
      growthPct,
    };
  });

  const topEvents = [...datedEvents].sort((a, b) => {
    const tierA = a.tier === "Must-Know" ? 1 : 0;
    const tierB = b.tier === "Must-Know" ? 1 : 0;
    if (tierB !== tierA) return tierB - tierA;
    return (b.corroboration_count || 0) - (a.corroboration_count || 0);
  });

  const callouts: StreamEventCallout[] = [];
  const usedBuckets = new Set<number>();
  const usedCompanies = new Set<string>();

  for (const ev of topEvents) {
    const bIdx = eventToBucketIdx.get(ev.event_id);
    if (bIdx === undefined || bIdx < 0) continue;
    if (usedBuckets.has(bIdx) && buckets.length >= 3) continue;
    // Prefer distinct companies for cleaner story diversity
    if (usedCompanies.has(ev.company_name) && callouts.length < 2) continue;
    usedBuckets.add(bIdx);
    usedCompanies.add(ev.company_name);

    const bucket = buckets[bIdx];
    const totalInBucket = Object.values(bucket.countsByTheme).reduce((s, v) => s + v, 0);
    callouts.push({
      eventId: ev.event_id,
      company: ev.company_name,
      title: ev.title,
      dateLabel: formatDayLabel(getEventTimestampMs(ev)),
      bucketIndex: bIdx,
      bucketLabel: bucket.label,
      yValue: Math.max(1, totalInBucket),
      event: ev,
    });
    if (callouts.length >= 3) break;
  }

  return { buckets, themesWithGrowth, callouts };
}

/**
 * Rank top 5 competitors strictly from real `events` and `trends` in window,
 * using quantile/rank-based 6-point sparklines when events cluster tightly so
 * every competitor's real activity curve is clearly readable.
 */
export function buildMomentumLeaders(
  events: ConsolidatedEventRecord[],
  trends: TrendRecord[],
  trackedCompanies: TrackedCompany[] = [],
  companyFilter: string = "all"
): MomentumLeader[] {
  const dated = (events || []).filter((e) => getEventTimestampMs(e) > 0);
  const compEvents = new Map<string, { display: string; list: ConsolidatedEventRecord[] }>();
  const matchesFilter = (name: string) =>
    companyFilter === "all" ||
    name.trim().toLowerCase() === companyFilter.trim().toLowerCase();

  const ensureGroup = (rawName: string) => {
    const clean = String(rawName || "").trim();
    const key = clean.toLowerCase();
    const existing = compEvents.get(key);
    if (existing) {
      existing.display = pickPreferredCompanyDisplay(existing.display, clean);
      return existing;
    }
    const created = { display: clean, list: [] as ConsolidatedEventRecord[] };
    compEvents.set(key, created);
    return created;
  };

  for (const tc of trackedCompanies || []) {
    if (!tc.is_target && tc.company_name && matchesFilter(tc.company_name)) {
      ensureGroup(tc.company_name);
    }
  }

  for (const ev of events || []) {
    const name = String(ev.company_name || "").trim();
    if (!name || !matchesFilter(name)) continue;
    ensureGroup(name).list.push(ev);
  }

  for (const t of trends || []) {
    for (const c of t.companies_involved || []) {
      const clean = String(c || "").trim();
      if (clean && matchesFilter(clean)) ensureGroup(clean);
    }
  }

  // Use sorted event timestamps to build 6 evenly-populated chronological quantiles
  const sortedGlobalTs = dated.map(getEventTimestampMs).sort((a, b) => a - b);
  const leaders: Omit<MomentumLeader, "rank">[] = [];

  for (const [lowerKey, group] of compEvents.entries()) {
    const sparkline = [0, 0, 0, 0, 0, 0];
    let totalSignals = 0;

    for (const ev of group.list) {
      const weight = Math.max(1, ev.corroboration_count || 1);
      totalSignals += weight;
      const ts = getEventTimestampMs(ev);
      if (ts > 0 && sortedGlobalTs.length > 1) {
        // Find chronological rank position among workspace events (0..5)
        let pos = sortedGlobalTs.findIndex((t) => t >= ts);
        if (pos < 0) pos = sortedGlobalTs.length - 1;
        const idx = Math.min(5, Math.floor((pos / sortedGlobalTs.length) * 6));
        sparkline[idx] += weight;
      } else {
        sparkline[5] += weight;
      }
    }

    if (totalSignals === 0) {
      const trendSum = (trends || [])
        .filter((t) =>
          (t.companies_involved || []).some(
            (c) => String(c || "").trim().toLowerCase() === lowerKey
          )
        )
        .reduce((s, t) => s + (t.distinct_story_count || 1), 0);
      totalSignals = trendSum;
      sparkline[5] = trendSum;
    }

    if (totalSignals === 0) continue;

    const firstHalf = sparkline[0] + sparkline[1] + sparkline[2];
    const secondHalf = sparkline[3] + sparkline[4] + sparkline[5];
    let growthPct: number | null = null;
    if (firstHalf > 0) {
      growthPct = Math.round(((secondHalf - firstHalf) / firstHalf) * 100);
    }

    leaders.push({
      company: group.display,
      totalSignals,
      growthPct,
      sparkline,
    });
  }

  return leaders
    .sort((a, b) => b.totalSignals - a.totalSignals || (b.growthPct ?? -999) - (a.growthPct ?? -999))
    .slice(0, 5)
    .map((item, idx) => ({
      rank: idx + 1,
      ...item,
    }));
}

export function buildCompanyThemeMatrix(
  events: ConsolidatedEventRecord[],
  themes: ExtractedTheme[],
  leaders: MomentumLeader[]
): HeatmapMatrixData {
  const companyNames = leaders.map((l) => l.company);
  if (companyNames.length === 0) {
    const seen = new Set<string>();
    for (const ev of events || []) {
      if (ev.company_name) seen.add(ev.company_name);
      if (seen.size >= 5) break;
    }
    companyNames.push(...seen);
  }

  let maxCellCount = 1;
  const rows = companyNames.map((company) => {
    const compEvents = (events || []).filter(
      (ev) => String(ev.company_name || "").toLowerCase() === company.toLowerCase()
    );
    const totalSignals = compEvents.reduce(
      (s, e) => s + Math.max(1, e.corroboration_count || 1),
      0
    );

    const cells: HeatmapCell[] = themes.map((th) => {
      const matching = compEvents.filter((ev) => matchEventToTheme(ev, themes)?.id === th.id);
      const count = matching.reduce(
        (s, e) => s + Math.max(1, e.corroboration_count || 1),
        0
      );
      if (count > maxCellCount) maxCellCount = count;
      const pct = totalSignals > 0 ? Math.round((count / totalSignals) * 100) : 0;
      return {
        company,
        themeId: th.id,
        themeLabel: th.label,
        count,
        pct,
        events: matching,
      };
    });

    return {
      company,
      totalSignals,
      cells,
    };
  });

  return {
    companies: companyNames,
    themes,
    rows,
    maxCellCount,
  };
}

/**
 * Pick up to 4 diverse, chronologically ordered market milestones and compute
 * matching axis labels strictly from those milestones' actual date span.
 */
export function buildSignificantMarketEvents(
  events: ConsolidatedEventRecord[]
): {
  milestones: SignificantTimelineEvent[];
  axisLabels: string[];
} {
  const dated = (events || []).filter((e) => getEventTimestampMs(e) > 0);
  if (dated.length === 0) return { milestones: [], axisLabels: [] };

  // Prefer non-routine announcements (avoid GitHub comment/label chatter when richer news exists)
  const isRoutineNoise = (title: string) =>
    /github\s+(issue|issuecomment|pull|release|tag)/i.test(title);

  const ranked = [...dated].sort((a, b) => {
    const noiseA = isRoutineNoise(a.title || "") ? 1 : 0;
    const noiseB = isRoutineNoise(b.title || "") ? 1 : 0;
    if (noiseA !== noiseB) return noiseA - noiseB;
    const tierA = a.tier === "Must-Know" ? 1 : 0;
    const tierB = b.tier === "Must-Know" ? 1 : 0;
    if (tierB !== tierA) return tierB - tierA;
    return (b.corroboration_count || 0) - (a.corroboration_count || 0);
  });

  const picked: ConsolidatedEventRecord[] = [];
  const usedDays = new Set<string>();
  const usedCompanyCounts = new Map<string, number>();

  // Pass 1: pick highest-impact events across distinct days & distinct companies
  for (const ev of ranked) {
    const day = formatDayKey(getEventTimestampMs(ev));
    const comp = String(ev.company_name || "").toLowerCase();
    if (usedDays.has(day)) continue;
    if ((usedCompanyCounts.get(comp) || 0) >= 1 && ranked.length > 4) continue;
    usedDays.add(day);
    usedCompanyCounts.set(comp, (usedCompanyCounts.get(comp) || 0) + 1);
    picked.push(ev);
    if (picked.length >= 4) break;
  }

  // Pass 2: if fewer than 3 unique days exist, allow additional distinct titles from different companies
  if (picked.length < 3) {
    const seenIds = new Set(picked.map((p) => p.event_id));
    const seenTitlePrefixes = new Set(
      picked.map((p) => String(p.title || "").trim().toLowerCase().slice(0, 24))
    );
    for (const ev of ranked) {
      if (seenIds.has(ev.event_id)) continue;
      const prefix = String(ev.title || "").trim().toLowerCase().slice(0, 24);
      if (seenTitlePrefixes.has(prefix)) continue;
      seenIds.add(ev.event_id);
      seenTitlePrefixes.add(prefix);
      picked.push(ev);
      if (picked.length >= 4) break;
    }
  }

  picked.sort((a, b) => getEventTimestampMs(a) - getEventTimestampMs(b));
  const minTs = getEventTimestampMs(picked[0]);
  const maxTs = getEventTimestampMs(picked[picked.length - 1]);
  const span = Math.max(maxTs - minTs, 1);

  const milestones = picked.map((ev, idx) => {
    const ts = getEventTimestampMs(ev);
    const rawPct =
      picked.length === 1
        ? 50
        : maxTs === minTs
        ? 16 + (idx / (picked.length - 1)) * 68
        : 12 + ((ts - minTs) / span) * 76;

    return {
      eventId: ev.event_id,
      company: ev.company_name,
      title: ev.title,
      dateIso: formatDayKey(ts),
      dateLabel: formatDayLabel(ts),
      positionPct: Math.round(Math.max(10, Math.min(86, rawPct))),
      corroborationCount: Math.max(1, ev.corroboration_count || 1),
      event: ev,
    };
  });

  // Enforce >= 24% horizontal separation across markers (back-and-forth pass) so cards never overlap
  const minGap = milestones.length <= 3 ? 28 : 24;
  for (let i = 1; i < milestones.length; i++) {
    if (milestones[i].positionPct - milestones[i - 1].positionPct < minGap) {
      milestones[i].positionPct = milestones[i - 1].positionPct + minGap;
    }
  }
  const maxRight = 88;
  if (milestones.length > 0 && milestones[milestones.length - 1].positionPct > maxRight) {
    milestones[milestones.length - 1].positionPct = maxRight;
    for (let i = milestones.length - 2; i >= 0; i--) {
      if (milestones[i + 1].positionPct - milestones[i].positionPct < minGap) {
        milestones[i].positionPct = Math.max(10, milestones[i + 1].positionPct - minGap);
      }
    }
  }

  // Derive bottom axis labels 1:1 from positioned milestones so dot, card, and axis tick match
  const axisLabels = milestones.map((m) => m.dateLabel);

  return { milestones, axisLabels };
}

export function formatRelativeTimeAgo(isoDate?: string): string {
  if (!isoDate) return "recently";
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return "recently";
  const diffMin = Math.max(1, Math.round((Date.now() - ts) / 60_000));
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.round(diffHours / 24);
  return `${diffDays}d ago`;
}
