"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Trophy,
  ArrowRight,
  Grid3x3,
  Calendar,
  TrendingUp,
  Activity,
  Clock,
  ListChecks,
  ExternalLink,
  X,
  Info,
} from "lucide-react";
import type { ConsolidatedEventRecord, TrendRecord } from "@/lib/api";
import {
  type HeatmapCell,
  type HeatmapMatrixData,
  type MomentumLeader,
  type SignificantTimelineEvent,
  THEME_COLORS,
  computeVectorGrowthPct,
  formatRelativeTimeAgo,
} from "@/lib/trends-analytics";

export interface EvidenceTriggerPayload {
  company_name: string;
  title: string;
  why_it_matters: string;
  raw_excerpt: string;
  url: string;
  source: string;
  published_at: string;
  confidence: string;
  tier: string;
}

function eventToEvidence(ev: ConsolidatedEventRecord): EvidenceTriggerPayload {
  return {
    company_name: ev.company_name,
    title: ev.title,
    why_it_matters:
      ev.why_it_matters ||
      ev.event_summary ||
      "Corroborated market development tracked in PrismIQ.",
    raw_excerpt: ev.raw_excerpt || ev.event_summary || ev.title,
    url: ev.url,
    source: (ev.contributing_sources && ev.contributing_sources[0]) || "Market Signal",
    published_at:
      ev.published_at || ev.latest_detected_at || ev.first_detected_at || "",
    confidence: ev.confidence || "High",
    tier: ev.tier || "Must-Know",
  };
}

const MONOGRAM_STYLES = [
  "bg-indigo-100 text-[#5b4fe9] border-indigo-200",
  "bg-sky-100 text-sky-700 border-sky-200",
  "bg-emerald-100 text-emerald-700 border-emerald-200",
  "bg-amber-100 text-amber-700 border-amber-200",
  "bg-rose-100 text-rose-700 border-rose-200",
];

function CompanyMonogram({ name, idx = 0 }: { name: string; idx?: number }) {
  const letters = String(name || "?")
    .trim()
    .slice(0, 2)
    .toUpperCase();
  const cls = MONOGRAM_STYLES[idx % MONOGRAM_STYLES.length];
  return (
    <span
      className={`w-6 h-6 rounded-full border inline-flex items-center justify-center text-[10px] font-extrabold shrink-0 ${cls}`}
    >
      {letters}
    </span>
  );
}

function AnimatedCountUp({
  target,
  prefix = "",
  suffix = "",
}: {
  target: number;
  prefix?: string;
  suffix?: string;
}) {
  const prefersReduced = useReducedMotion();
  const [animatedVal, setAnimatedVal] = React.useState(0);

  React.useEffect(() => {
    if (prefersReduced) return;
    let raf = 0;
    const start = performance.now();
    const duration = 550;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setAnimatedVal(Math.round(target * eased));
      if (progress < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, prefersReduced]);

  const displayVal = prefersReduced ? target : animatedVal;

  return (
    <span className="tabular-nums">
      {prefix}
      {displayVal}
      {suffix}
    </span>
  );
}

function MiniLineSparkline({
  points,
  color = "#5b4fe9",
}: {
  points: number[];
  color?: string;
}) {
  const prefersReduced = useReducedMotion();
  const max = Math.max(...points, 1);
  const w = 52;
  const h = 18;
  const stepX = w / Math.max(points.length - 1, 1);
  const pts = points
    .map((v, i) => {
      const x = Math.round(i * stepX);
      const y = Math.round(h - 2 - (Math.max(0, v) / max) * (h - 4));
      return `${x},${y}`;
    })
    .join(" ");

  return (
    <svg width={w} height={h} className="overflow-visible shrink-0" aria-hidden="true">
      <motion.polyline
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
        initial={prefersReduced ? false : { pathLength: 0, opacity: 0.3 }}
        animate={{ pathLength: 1, opacity: 1 }}
        transition={{ duration: 0.6, ease: "easeOut" }}
      />
    </svg>
  );
}

// ============================================================================
// 2. Momentum Leaders
// ============================================================================
export function MomentumLeadersCard({
  leaders,
  selectedCompanyFilter,
  onSelectCompany,
}: {
  leaders: MomentumLeader[];
  selectedCompanyFilter: string;
  onSelectCompany: (company: string) => void;
}) {
  const prefersReduced = useReducedMotion();

  return (
    <motion.div
      initial={prefersReduced ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, delay: 0.05 }}
      className="lg:col-span-4 app-card p-5 flex flex-col justify-between"
    >
      <div>
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <span className="w-7 h-7 rounded-xl bg-indigo-50 text-[#5b4fe9] flex items-center justify-center shrink-0">
              <Trophy className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-sm font-extrabold text-[#0f172a]">Momentum Leaders</h2>
              <p className="text-[11px] text-[#64748b]">
                Which companies are gaining the most?
              </p>
            </div>
          </div>
          <Link
            href="/app/competitors"
            className="text-[11px] font-bold text-[#5b4fe9] hover:text-[#4f46e5] inline-flex items-center gap-1 shrink-0"
          >
            <span>View all</span>
            <ArrowRight className="w-3 h-3" />
          </Link>
        </div>

        {leaders.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#64748b]">
            No competitor momentum signals recorded in this window.
          </div>
        ) : (
          <div className="divide-y divide-indigo-100/60">
            {leaders.map((leader, idx) => {
              const isSelected =
                selectedCompanyFilter !== "all" &&
                selectedCompanyFilter.toLowerCase() === leader.company.toLowerCase();
              const isNeg = leader.growthPct !== null && leader.growthPct < 0;
              return (
                <motion.button
                  key={leader.company}
                  type="button"
                  layout={!prefersReduced}
                  onClick={() =>
                    onSelectCompany(isSelected ? "all" : leader.company)
                  }
                  className={`w-full py-2.5 px-2 -mx-2 rounded-xl flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? "bg-indigo-50/90 ring-1 ring-[#5b4fe9]/30"
                      : "hover:bg-white/75"
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-4 text-xs font-bold text-[#64748b] font-mono shrink-0">
                      {leader.rank}
                    </span>
                    <CompanyMonogram name={leader.company} idx={idx} />
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#0f172a] truncate">
                        {leader.company}
                      </div>
                      <div className="text-[10px] text-[#64748b]">
                        {leader.totalSignals} signals
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    <MiniLineSparkline
                      points={leader.sparkline}
                      color={isNeg ? "#d97706" : "#5b4fe9"}
                    />
                    <span
                      className={`text-xs font-extrabold font-mono min-w-[46px] text-right ${
                        leader.growthPct === null
                          ? "text-[#5b4fe9]"
                          : leader.growthPct >= 0
                          ? "text-emerald-600"
                          : "text-amber-600"
                      }`}
                    >
                      {leader.growthPct === null ? (
                        "Active"
                      ) : (
                        <AnimatedCountUp
                          target={Math.abs(leader.growthPct)}
                          prefix={leader.growthPct >= 0 ? "+" : "-"}
                          suffix="%"
                        />
                      )}
                    </span>
                  </div>
                </motion.button>
              );
            })}
          </div>
        )}
      </div>
    </motion.div>
  );
}

// ============================================================================
// 3. Company vs Theme Activity Heatmap + Click-to-Inspect Evidence Drawer
// ============================================================================
function pastelCellStyle(colIdx: number, count: number, maxCount: number): React.CSSProperties {
  if (count <= 0) {
    return {
      backgroundColor: "rgba(248, 250, 252, 0.9)",
      color: "#94a3b8",
    };
  }
  const baseHex = THEME_COLORS[colIdx % THEME_COLORS.length];
  const ratio = Math.max(0.25, Math.min(1, count / Math.max(maxCount, 1)));
  // Pastel RGB tint per column
  const hexMap: Record<string, [number, number, number]> = {
    "#6366f1": [99, 102, 241],
    "#38bdf8": [56, 189, 248],
    "#2dd4bf": [45, 212, 191],
    "#fbbf24": [251, 191, 36],
    "#f472b6": [244, 114, 182],
  };
  const [r, g, b] = hexMap[baseHex] || [99, 102, 241];
  const alpha = Number((0.22 + ratio * 0.62).toFixed(2));
  const useLightText = baseHex === "#6366f1" && ratio >= 0.72;
  return {
    backgroundColor: `rgba(${r}, ${g}, ${b}, ${alpha})`,
    color: useLightText ? "#ffffff" : "#0f172a",
  };
}

export function CompanyThemeHeatmapCard({
  matrix,
  onOpenEvidence,
}: {
  matrix: HeatmapMatrixData;
  onOpenEvidence: (ev: EvidenceTriggerPayload) => void;
}) {
  const prefersReduced = useReducedMotion();
  const [selectedCell, setSelectedCell] = React.useState<HeatmapCell | null>(null);
  const [hoveredCol, setHoveredCol] = React.useState<number | null>(null);

  return (
    <motion.section
      initial={prefersReduced ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, delay: 0.1 }}
      className="app-card p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <span className="w-7 h-7 rounded-xl bg-indigo-50 text-[#5b4fe9] flex items-center justify-center">
            <Grid3x3 className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-extrabold text-[#0f172a]">
              Company vs Theme Activity
            </h2>
            <p className="text-[11px] text-[#64748b]">
              Signals this period · Click any cell to inspect supporting evidence
            </p>
          </div>
        </div>
        {selectedCell && (
          <button
            type="button"
            onClick={() => setSelectedCell(null)}
            className="text-[11px] font-bold text-[#5b4fe9] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Close Evidence</span>
          </button>
        )}
      </div>

      {matrix.rows.length === 0 || matrix.themes.length === 0 ? (
        <div className="py-8 text-center text-xs text-[#64748b]">
          No company-by-theme activity available in this date range.
        </div>
      ) : (
        <div className="flex flex-col lg:flex-row gap-4 items-stretch">
          <div className="flex-1 overflow-x-auto">
            <table className="w-full border-separate border-spacing-1 text-xs min-w-[620px]">
              <thead>
                <tr>
                  <th className="text-left font-bold text-[11px] text-[#64748b] pb-1.5 px-2 w-40">
                    Company
                  </th>
                  {matrix.themes.map((th, colIdx) => (
                    <th
                      key={th.id}
                      className={`text-center font-bold text-[11px] pb-1.5 px-2 transition-colors ${
                        hoveredCol === colIdx ? "text-[#5b4fe9]" : "text-[#0f172a]"
                      }`}
                    >
                      {th.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrix.rows.map((row, rowIdx) => (
                  <tr key={row.company}>
                    <td className="py-1.5 px-2">
                      <div className="flex items-center gap-2">
                        <CompanyMonogram name={row.company} idx={rowIdx} />
                        <span className="font-bold text-[#0f172a] truncate">
                          {row.company}
                        </span>
                      </div>
                    </td>
                    {row.cells.map((cell, colIdx) => {
                      const isActive =
                        selectedCell?.company === cell.company &&
                        selectedCell?.themeId === cell.themeId;
                      return (
                        <td key={cell.themeId} className="p-0">
                          <button
                            type="button"
                            onMouseEnter={() => setHoveredCol(colIdx)}
                            onMouseLeave={() => setHoveredCol(null)}
                            onClick={() =>
                              setSelectedCell(isActive ? null : cell)
                            }
                            style={pastelCellStyle(colIdx, cell.count, matrix.maxCellCount)}
                            className={`w-full py-2.5 px-2 rounded-lg text-center font-semibold text-xs transition-all cursor-pointer ${
                              isActive
                                ? "ring-2 ring-[#0f172a] scale-[1.02] shadow-sm"
                                : "hover:brightness-95 hover:scale-[1.01]"
                            }`}
                          >
                            {cell.count > 0 ? (
                              <span>
                                {cell.pct}%{" "}
                                <span className="opacity-75 font-mono">
                                  ({cell.count})
                                </span>
                              </span>
                            ) : (
                              <span className="opacity-65">0 (0)</span>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Right Vertical Gradient Legend Scale */}
          <div className="hidden lg:flex flex-col items-center justify-between py-2 px-2 shrink-0">
            <span className="text-[10px] font-bold text-[#64748b] font-mono">
              {matrix.maxCellCount}
            </span>
            <div
              className="w-3 flex-1 my-1.5 rounded-full"
              style={{
                background:
                  "linear-gradient(180deg, #6366f1 0%, #38bdf8 38%, #fde68a 72%, #fbcfe8 100%)",
              }}
            />
            <span className="text-[10px] font-bold text-[#64748b] font-mono">0</span>
          </div>
        </div>
      )}

      {/* Click-to-Open Supporting Evidence Strip */}
      <AnimatePresence>
        {selectedCell && (
          <motion.div
            initial={prefersReduced ? false : { opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="rounded-2xl bg-indigo-50/55 border border-indigo-200/70 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-xs font-extrabold text-[#0f172a]">
                  Supporting Evidence: {selectedCell.company} × {selectedCell.themeLabel}{" "}
                  <span className="font-mono text-[#5b4fe9]">
                    ({selectedCell.events.length} event{selectedCell.events.length === 1 ? "" : "s"}, {selectedCell.count} signals)
                  </span>
                </div>
              </div>
              {selectedCell.events.length === 0 ? (
                <p className="text-xs text-[#64748b]">
                  No signals matched this company-theme intersection during the selected window.
                </p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {selectedCell.events.slice(0, 6).map((ev) => (
                    <button
                      key={ev.event_id}
                      type="button"
                      onClick={() => onOpenEvidence(eventToEvidence(ev))}
                      className="text-left rounded-xl bg-white/95 hover:bg-white border border-indigo-100 hover:border-[#5b4fe9] p-3 transition-all shadow-2xs flex flex-col justify-between gap-2 cursor-pointer group"
                    >
                      <div className="text-xs font-bold text-[#0f172a] group-hover:text-[#5b4fe9] line-clamp-2">
                        {ev.title}
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-[#64748b]">
                        <span>
                          {(ev.published_at || ev.latest_detected_at || "").slice(0, 10) || "Recent"} ·{" "}
                          {ev.corroboration_count || 1}{" "}
                          {(ev.corroboration_count || 1) === 1 ? "source" : "sources"}
                        </span>
                        <ExternalLink className="w-3 h-3 text-[#5b4fe9]" />
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.section>
  );
}

// ============================================================================
// 5. Active Storylines Panel (Right column inside Storyline Landscape)
// ============================================================================
function MiniStoryBars({
  vector,
  status,
}: {
  vector: [number, number, number];
  status: string;
}) {
  const prefersReduced = useReducedMotion();
  // Build a 6-bar visual from the 3-week vector with midpoint interpolation
  const bars = [
    vector[0],
    Math.round((vector[0] + vector[1]) / 2),
    vector[1],
    Math.round((vector[1] + vector[2]) / 2),
    vector[2],
    Math.max(0, vector[2]),
  ];
  const max = Math.max(...bars, 1);
  const s = status.toLowerCase();
  const barColor =
    s === "surging"
      ? "bg-emerald-500"
      : s === "building"
      ? "bg-[#5b4fe9]"
      : s === "fading"
      ? "bg-amber-400"
      : "bg-slate-400";

  return (
    <div className="flex items-end gap-1 h-7 shrink-0" aria-hidden="true">
      {bars.map((val, i) => {
        const hPct = val === 0 ? 14 : Math.max(22, Math.round((val / max) * 100));
        return (
          <motion.div
            key={i}
            initial={prefersReduced ? false : { scaleY: 0.2 }}
            animate={{ scaleY: 1 }}
            transition={{ duration: 0.35, delay: i * 0.04 }}
            style={{ height: `${hPct}%`, transformOrigin: "bottom" }}
            className={`w-1.5 rounded-t-xs ${barColor} ${
              val === 0 ? "opacity-30" : i >= 4 ? "opacity-100" : "opacity-75"
            }`}
          />
        );
      })}
    </div>
  );
}

function statusPillStyle(status: string) {
  const s = status.toLowerCase();
  if (s === "surging") {
    return {
      pill: "bg-emerald-50 text-emerald-700 border-emerald-200",
      iconWrap: "bg-emerald-50 text-emerald-600",
      Icon: TrendingUp,
      label: "SURGING",
    };
  }
  if (s === "building") {
    return {
      pill: "bg-indigo-50 text-[#5b4fe9] border-indigo-200",
      iconWrap: "bg-indigo-50 text-[#5b4fe9]",
      Icon: Activity,
      label: "BUILDING",
    };
  }
  if (s === "fading") {
    return {
      pill: "bg-amber-50 text-amber-700 border-amber-200",
      iconWrap: "bg-amber-50 text-amber-600",
      Icon: Clock,
      label: "FADING",
    };
  }
  return {
    pill: "bg-slate-100 text-slate-600 border-slate-200",
    iconWrap: "bg-slate-100 text-slate-600",
    Icon: Activity,
    label: status.toUpperCase(),
  };
}

export function ActiveStorylinesList({
  trends,
  selectedTrendId,
  onSelectTrend,
  events,
  onOpenEvidence,
}: {
  trends: TrendRecord[];
  selectedTrendId: string | null;
  onSelectTrend: (clusterId: string) => void;
  events: ConsolidatedEventRecord[];
  onOpenEvidence: (ev: EvidenceTriggerPayload) => void;
}) {
  const prefersReduced = useReducedMotion();

  // Always ensure the selected storyline is among the visible top cards
  const visibleStorylines = React.useMemo(() => {
    const top = trends.slice(0, 4);
    if (
      selectedTrendId &&
      !top.some((t) => t.cluster_id === selectedTrendId)
    ) {
      const match = trends.find((t) => t.cluster_id === selectedTrendId);
      if (match) return [match, ...top.slice(0, 3)];
    }
    return top;
  }, [trends, selectedTrendId]);

  const totalSignals = trends.reduce(
    (s, t) => s + (t.raw_event_count || t.distinct_story_count || 0),
    0
  );
  const allCompetitors = new Set<string>();
  trends.forEach((t) =>
    t.companies_involved.forEach((c) => {
      const clean = String(c || "").trim().toLowerCase();
      if (clean) allCompetitors.add(clean);
    })
  );
  const latestIso = trends
    .map((t) => t.latest_detected_at)
    .filter(Boolean)
    .sort()
    .pop();

  return (
    <div className="lg:col-span-5 flex flex-col justify-between space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ListChecks className="w-4 h-4 text-[#5b4fe9]" />
          <h3 className="text-sm font-extrabold text-[#0f172a]">Active Storylines</h3>
        </div>
        <span className="text-[11px] font-semibold text-[#64748b]">
          {trends.length} total
        </span>
      </div>

      {visibleStorylines.length === 0 ? (
        <div className="py-10 text-center text-xs text-[#64748b] rounded-2xl border border-dashed border-indigo-200">
          No active storylines match the selected filter.
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleStorylines.map((t) => {
            const isExpanded = t.cluster_id === selectedTrendId;
            const st = statusPillStyle(t.momentum.label);
            const StatusIcon = st.Icon;
            const deltaPct = computeVectorGrowthPct(t.momentum.vector);
            const matchingEvents = events.filter((ev) =>
              t.companies_involved.some(
                (c) => c.toLowerCase() === String(ev.company_name || "").toLowerCase()
              )
            );

            return (
              <motion.div
                key={t.cluster_id}
                layout={!prefersReduced}
                className={`rounded-2xl border transition-all overflow-hidden ${
                  isExpanded
                    ? "bg-white border-[#5b4fe9] shadow-md ring-1 ring-[#5b4fe9]/25"
                    : "bg-white/85 border-indigo-100/80 hover:border-indigo-300 hover:bg-white"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectTrend(t.cluster_id)}
                  className="w-full p-3.5 flex items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span
                      className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${st.iconWrap}`}
                    >
                      <StatusIcon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-extrabold text-[#0f172a] truncate">
                          {t.representative_title || t.trend_name}
                        </span>
                        <span
                          className={`text-[9px] font-extrabold px-2 py-0.5 rounded-full border shrink-0 ${st.pill}`}
                        >
                          {st.label}
                        </span>
                      </div>
                      <div className="text-[11px] text-[#64748b] truncate mt-0.5">
                        {deltaPct !== null ? (
                          <>
                            WoW:{" "}
                            <strong
                              className={
                                deltaPct >= 0 ? "text-emerald-700" : "text-amber-700"
                              }
                            >
                              {deltaPct >= 0 ? "+" : ""}
                              {deltaPct}%
                            </strong>{" "}
                            ·{" "}
                          </>
                        ) : (
                          <>
                            Pulse:{" "}
                            <strong className="text-[#0f172a] font-mono">
                              [{t.momentum.vector.join("·")}]
                            </strong>{" "}
                            ·{" "}
                          </>
                        )}
                        {t.raw_event_count || t.distinct_story_count} signals · Competitors:{" "}
                        {t.companies_involved.slice(0, 3).join(", ")}
                        {t.companies_involved.length > 3
                          ? ` +${t.companies_involved.length - 3}`
                          : ""}
                      </div>
                    </div>
                  </div>

                  <MiniStoryBars vector={t.momentum.vector} status={t.momentum.label} />
                </button>

                <AnimatePresence initial={false}>
                  {isExpanded && (
                    <motion.div
                      initial={prefersReduced ? false : { height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.2 }}
                      className="overflow-hidden border-t border-indigo-100/70 bg-indigo-50/35 px-3.5 py-2.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <div className="flex flex-wrap gap-1">
                          {t.companies_involved.map((comp) => (
                            <span
                              key={comp}
                              className="px-2 py-0.5 rounded-md bg-white border border-indigo-100 text-[10px] font-bold text-[#334155]"
                            >
                              {comp}
                            </span>
                          ))}
                        </div>
                        <span className="font-mono text-[10px] font-bold text-[#5b4fe9]">
                          [{t.momentum.vector.join(" · ")}] ·{" "}
                          {Math.round((t.relevance_score || 0.5) * 100)}% relevance
                        </span>
                      </div>
                      {matchingEvents[0] && (
                        <button
                          type="button"
                          onClick={() => onOpenEvidence(eventToEvidence(matchingEvents[0]))}
                          className="w-full text-left text-[11px] text-[#475569] hover:text-[#5b4fe9] flex items-center justify-between gap-2 bg-white/80 px-2.5 py-1.5 rounded-lg border border-indigo-100/70 cursor-pointer"
                        >
                          <span className="truncate">
                            Latest: <strong className="text-[#0f172a]">{matchingEvents[0].title}</strong>
                          </span>
                          <ExternalLink className="w-3 h-3 shrink-0 text-[#5b4fe9]" />
                        </button>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </motion.div>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between text-[11px] text-[#64748b] pt-2 border-t border-indigo-100/70">
        <span>
          {totalSignals} {totalSignals === 1 ? "signal" : "signals"} · {allCompetitors.size}{" "}
          {allCompetitors.size === 1 ? "competitor" : "competitors"} · Latest detected{" "}
          {formatRelativeTimeAgo(latestIso)}
        </span>
        <Info className="w-3.5 h-3.5 text-[#94a3b8] shrink-0" />
      </div>
    </div>
  );
}

// ============================================================================
// 6. Significant Market Events (Horizontal Chronological Timeline)
// ============================================================================
export function SignificantMarketEventsCard({
  events,
  axisLabels,
  onOpenEvidence,
}: {
  events: SignificantTimelineEvent[];
  axisLabels: string[];
  onOpenEvidence: (ev: EvidenceTriggerPayload) => void;
}) {
  const prefersReduced = useReducedMotion();
  const [activeEventId, setActiveEventId] = React.useState<string | null>(null);

  const selected = React.useMemo(
    () => events.find((e) => e.eventId === activeEventId) || null,
    [events, activeEventId]
  );

  return (
    <motion.section
      initial={prefersReduced ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.28, delay: 0.16 }}
      className="app-card p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-[#5b4fe9]" />
          <h2 className="text-sm font-extrabold text-[#0f172a]">
            Significant Market Events
          </h2>
        </div>
        <span className="text-[11px] text-[#64748b]">
          Click any milestone to inspect event details &amp; provenance
        </span>
      </div>

      {events.length === 0 ? (
        <div className="py-6 text-center text-xs text-[#64748b]">
          No dated market milestones available in this window.
        </div>
      ) : (
        <div className="space-y-4">
          {/* Desktop / Tablet Horizontal Timeline */}
          <div className="relative pt-14 pb-8 px-4 overflow-x-auto">
            <div className="relative min-w-[820px]">
              {/* Event Markers along top */}
              {events.map((ev, idx) => {
                const isSelected = ev.eventId === activeEventId;
                return (
                  <motion.button
                    key={ev.eventId}
                    type="button"
                    initial={prefersReduced ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.28, delay: 0.12 + idx * 0.1 }}
                    onClick={() =>
                      setActiveEventId(isSelected ? null : ev.eventId)
                    }
                    style={{ left: `${ev.positionPct}%` }}
                    className="absolute -top-13 -translate-x-1/2 flex flex-col items-center group cursor-pointer focus:outline-none"
                  >
                    <div
                      className={`flex items-center gap-2 px-2.5 py-1.5 rounded-xl border transition-all shadow-2xs ${
                        isSelected
                          ? "bg-white border-[#5b4fe9] ring-2 ring-[#5b4fe9]/25 scale-105"
                          : "bg-white/90 border-indigo-100/80 hover:border-[#5b4fe9] hover:bg-white"
                      }`}
                    >
                      <CompanyMonogram name={ev.company} idx={idx} />
                      <div className="text-left max-w-[140px]">
                        <div className="text-[11px] font-bold text-[#0f172a] truncate group-hover:text-[#5b4fe9]">
                          {ev.company} — {ev.title}
                        </div>
                        <div className="text-[10px] font-medium text-[#64748b]">
                          {ev.dateLabel}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`w-0.5 h-3 ${
                        isSelected ? "bg-[#5b4fe9]" : "bg-indigo-300"
                      }`}
                    />
                    <span
                      className={`w-2.5 h-2.5 rounded-full border-2 transition-transform ${
                        isSelected
                          ? "bg-[#5b4fe9] border-white scale-125"
                          : "bg-white border-[#5b4fe9] group-hover:scale-125"
                      }`}
                    />
                  </motion.button>
                );
              })}

              {/* Progressive Drawing Axis Line */}
              <motion.div
                initial={prefersReduced ? false : { scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{ duration: 0.6, ease: "easeOut" }}
                style={{ transformOrigin: "left" }}
                className="h-0.5 w-full bg-gradient-to-r from-indigo-300 via-[#5b4fe9] to-indigo-400 rounded-full mt-2"
              />

              {/* Date Axis Labels aligned 1:1 beneath each milestone marker */}
              <div className="relative h-5 mt-2 text-[11px] font-semibold text-[#64748b]">
                {events.map((ev, idx) => {
                  const isSelected = ev.eventId === activeEventId;
                  return (
                    <span
                      key={`${ev.eventId}-tick`}
                      style={{ left: `${ev.positionPct}%` }}
                      className={`absolute -translate-x-1/2 whitespace-nowrap transition-colors ${
                        isSelected ? "text-[#5b4fe9] font-bold" : "text-[#64748b]"
                      }`}
                    >
                      {axisLabels[idx] || ev.dateLabel}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Expanded Event Details Drawer on Click */}
          <AnimatePresence>
            {selected && (
              <motion.div
                initial={prefersReduced ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.18 }}
                className="rounded-2xl bg-indigo-50/55 border border-indigo-200/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-extrabold text-[#5b4fe9]">
                      {selected.company}
                    </span>
                    <span className="text-[#64748b]">· {selected.dateLabel}</span>
                    <span className="px-2 py-0.5 rounded-full bg-white border border-indigo-100 font-semibold text-[#475569]">
                      {selected.corroborationCount} corroborating{" "}
                      {selected.corroborationCount === 1 ? "source" : "sources"}
                    </span>
                  </div>
                  <div className="text-sm font-extrabold text-[#0f172a]">
                    {selected.title}
                  </div>
                  <p className="text-xs text-[#475569] line-clamp-2">
                    {selected.event.why_it_matters || selected.event.event_summary}
                  </p>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onOpenEvidence(eventToEvidence(selected.event))}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold cursor-pointer"
                  >
                    <span>Open Evidence</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEventId(null)}
                    aria-label="Close event details"
                    className="p-2 rounded-xl border border-indigo-200 bg-white text-[#64748b] hover:text-[#0f172a] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </motion.section>
  );
}
