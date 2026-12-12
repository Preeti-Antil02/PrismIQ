"use client";

import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { AlertCircle, Calendar, Share2, Sparkles, Users } from "lucide-react";
import { useWorkspace, useAppEvidence } from "./AppShell";
import { IntelligenceLoadingOrb } from "./IntelligenceLoadingOrb";
import { FloatingPipelineIndicator } from "./FloatingPipelineIndicator";
import { EChart, type EChartClickParams } from "@/components/ui/EChart";
import { PrismEmptyState } from "./PrismPrimitives";
import {
  MomentumLeadersCard,
  CompanyThemeHeatmapCard,
  ActiveStorylinesList,
  SignificantMarketEventsCard,
} from "./TrendsReferenceSections";
import {
  buildEmergingStreamOption,
  buildReferenceBubbleOption,
} from "@/lib/echarts-trends";
import {
  type DateRangeKey,
  type StreamEventCallout,
  buildCompanyThemeMatrix,
  buildEmergingTrendsSeries,
  buildMomentumLeaders,
  buildSignificantMarketEvents,
  dedupeCompanyNames,
  extractWorkspaceThemes,
  filterEventsByWindow,
  filterTrendsByCompany,
} from "@/lib/trends-analytics";
import {
  fetchEvents,
  fetchTrackedCompanies,
  fetchTrends,
  type ConsolidatedEventRecord,
  type TrackedCompany,
  type TrendRecord,
} from "@/lib/api";

const MOMENTUM_LEGEND = [
  { key: "surging", label: "Surging", dot: "bg-emerald-400" },
  { key: "building", label: "Building", dot: "bg-[#6366f1]" },
  { key: "fading", label: "Fading", dot: "bg-amber-400" },
  { key: "transient", label: "Transient", dot: "bg-slate-400" },
];

export function TrendsPage() {
  const { targetCompany, tenantId } = useWorkspace();
  return <TrendsPageContent key={`${tenantId || "default"}:${targetCompany || "default"}`} />;
}

function TrendsPageContent() {
  const { targetCompany, tenantId, pipeline, pipelineSyncVersion, pipelineJustCompleted } =
    useWorkspace();
  const { openEvidence } = useAppEvidence();
  const prefersReduced = useReducedMotion();

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [partialWarning, setPartialWarning] = React.useState<string | null>(null);
  const [trends, setTrends] = React.useState<TrendRecord[]>([]);
  const [events, setEvents] = React.useState<ConsolidatedEventRecord[]>([]);
  const [companies, setCompanies] = React.useState<TrackedCompany[]>([]);

  // Global Interactive Filters (matching reference header controls)
  const [dateRange, setDateRange] = React.useState<DateRangeKey>("6m");
  const [companyFilter, setCompanyFilter] = React.useState<string>("all");
  const [momentumFilter, setMomentumFilter] = React.useState<string>("all");
  const [activeThemeId, setActiveThemeId] = React.useState<string | null>(null);
  const [selectedTrendId, setSelectedTrendId] = React.useState<string | null>(null);

  const prevSyncRef = React.useRef(pipelineSyncVersion);
  const loadData = React.useCallback(
    async (silent: boolean | unknown = false) => {
      const isSilent = silent === true;
      if (!isSilent) setLoading(true);
      setError(null);
      setPartialWarning(null);
      try {
        const [trendsRes, eventsRes, compsRes] = await Promise.allSettled([
          fetchTrends({ limit: 50, tenantId, target_company: targetCompany }),
          fetchEvents({ limit: 500, tenantId, target_company: targetCompany }),
          fetchTrackedCompanies(tenantId, targetCompany),
        ]);

        const trendList =
          trendsRes.status === "fulfilled" ? trendsRes.value.trends || [] : [];
        const eventList =
          eventsRes.status === "fulfilled" ? eventsRes.value.events || [] : [];
        const compList = compsRes.status === "fulfilled" ? compsRes.value || [] : [];

        if (trendsRes.status === "rejected" && eventsRes.status === "rejected") {
          throw new Error("Failed to load market trends and events.");
        }
        if (trendsRes.status === "rejected") {
          setPartialWarning("Some trend clusters could not be loaded — displaying live market events.");
        } else if (eventsRes.status === "rejected") {
          setPartialWarning("Some market events could not be loaded — displaying trend clusters.");
        }

        setTrends(trendList);
        setEvents(eventList);
        setCompanies(compList);

        if (trendList.length > 0) {
          const requestedId =
            typeof window !== "undefined"
              ? new URLSearchParams(window.location.search).get("cluster_id")
              : null;
          setSelectedTrendId((prev) => {
            if (requestedId && trendList.some((t) => t.cluster_id === requestedId)) {
              return requestedId;
            }
            return trendList.some((t) => t.cluster_id === prev)
              ? prev
              : trendList[0].cluster_id;
          });
        } else {
          setSelectedTrendId(null);
        }
      } catch (err: unknown) {
        if (!isSilent) {
          setError(err instanceof Error ? err.message : "Failed to load market trends");
        }
      } finally {
        if (!isSilent) setLoading(false);
      }
    },
    [targetCompany, tenantId]
  );

  React.useEffect(() => {
    const isSyncRefresh = prevSyncRef.current !== pipelineSyncVersion;
    prevSyncRef.current = pipelineSyncVersion;
    loadData(isSyncRefresh);
  }, [loadData, pipelineSyncVersion]);

  // Derived real datasets within selected date range & competitor filter
  const scopedEvents = React.useMemo(
    () => filterEventsByWindow(events, dateRange, companyFilter),
    [events, dateRange, companyFilter]
  );

  const scopedTrends = React.useMemo(
    () => filterTrendsByCompany(trends, companyFilter),
    [trends, companyFilter]
  );

  const themes = React.useMemo(
    () => extractWorkspaceThemes(scopedTrends, scopedEvents),
    [scopedTrends, scopedEvents]
  );

  const emergingSeries = React.useMemo(
    () => buildEmergingTrendsSeries(scopedEvents, themes, dateRange),
    [scopedEvents, themes, dateRange]
  );

  const leaders = React.useMemo(
    () => buildMomentumLeaders(scopedEvents, scopedTrends, companies, companyFilter),
    [scopedEvents, scopedTrends, companies, companyFilter]
  );

  const heatmapMatrix = React.useMemo(
    () => buildCompanyThemeMatrix(scopedEvents, emergingSeries.themesWithGrowth, leaders),
    [scopedEvents, emergingSeries.themesWithGrowth, leaders]
  );

  const significantEventsData = React.useMemo(
    () => buildSignificantMarketEvents(scopedEvents),
    [scopedEvents]
  );

  const bubbleFilteredTrends = React.useMemo(() => {
    if (momentumFilter === "all") return scopedTrends;
    return scopedTrends.filter(
      (t) => String(t.momentum.label || "").toLowerCase() === momentumFilter
    );
  }, [scopedTrends, momentumFilter]);

  const effectiveSelectedTrendId = React.useMemo(() => {
    if (
      selectedTrendId &&
      bubbleFilteredTrends.some((t) => t.cluster_id === selectedTrendId)
    ) {
      return selectedTrendId;
    }
    return bubbleFilteredTrends[0]?.cluster_id || null;
  }, [bubbleFilteredTrends, selectedTrendId]);

  const emergingStreamOption = React.useMemo(
    () =>
      buildEmergingStreamOption({
        buckets: emergingSeries.buckets,
        themes: emergingSeries.themesWithGrowth,
        callouts: emergingSeries.callouts,
        activeThemeId,
        reducedMotion: Boolean(prefersReduced),
      }),
    [emergingSeries, activeThemeId, prefersReduced]
  );

  const referenceBubbleOption = React.useMemo(
    () =>
      buildReferenceBubbleOption({
        trends: scopedTrends,
        selectedTrendId: effectiveSelectedTrendId,
        momentumFilter,
        reducedMotion: Boolean(prefersReduced),
      }),
    [scopedTrends, effectiveSelectedTrendId, momentumFilter, prefersReduced]
  );

  const handleStreamClick = React.useCallback(
    (params: EChartClickParams) => {
      const d = params.data as { callout?: StreamEventCallout } | undefined;
      if (d?.callout?.event) {
        const ev = d.callout.event;
        openEvidence({
          company_name: ev.company_name,
          title: ev.title,
          why_it_matters:
            ev.why_it_matters ||
            ev.event_summary ||
            "Major market announcement plotted on Emerging Trends.",
          raw_excerpt: ev.raw_excerpt || ev.title,
          url: ev.url,
          source: (ev.contributing_sources && ev.contributing_sources[0]) || "News",
          published_at: ev.published_at || ev.latest_detected_at || "",
          confidence: ev.confidence || "High",
          tier: ev.tier || "Must-Know",
        });
      }
    },
    [openEvidence]
  );

  const handleBubbleClick = React.useCallback((params: EChartClickParams) => {
    const d = params.data as { clusterId?: string } | undefined;
    if (d?.clusterId) {
      setSelectedTrendId(d.clusterId);
    }
  }, []);

  const competitorOptions = React.useMemo(() => {
    const names: string[] = [];
    companies.forEach((c) => {
      if (!c.is_target && c.company_name) names.push(c.company_name);
    });
    events.forEach((e) => {
      if (e.company_name) names.push(e.company_name);
    });
    return dedupeCompanyNames(names);
  }, [companies, events]);

  if (loading || pipeline?.is_active) {
    return (
      <IntelligenceLoadingOrb
        mode={pipeline?.is_active ? "pipeline" : "compact"}
        targetCompany={targetCompany}
        pipeline={pipeline}
        label={pipeline?.is_active ? undefined : `Loading ${targetCompany} Trends...`}
      />
    );
  }

  return (
    <div className="space-y-5 pb-12">
      <FloatingPipelineIndicator
        pipeline={pipeline}
        justCompleted={pipelineJustCompleted}
        targetCompany={targetCompany}
      />

      {/* Top Header matching reference image */}
      <motion.header
        initial={prefersReduced ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25 }}
        className="flex flex-col md:flex-row md:items-center justify-between gap-4"
      >
        <div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/85 border border-indigo-200/60 shadow-2xs mb-2">
            <span className="w-2 h-2 rounded-full bg-[#5b4fe9]" />
            <span className="text-[11px] font-bold text-[#475569]">
              Market Intelligence
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-[#0f172a]">
            Market Trends &amp;{" "}
            <span className="app-gradient-text italic font-extrabold">Storylines</span>
          </h1>
          <p className="text-xs sm:text-sm text-[#64748b] mt-1">
            Track emerging themes, understand competitive momentum and follow the events shaping the market.
          </p>
        </div>

        {/* Date Range & Competitor Pill Dropdowns */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-white/90 border border-indigo-200/70 shadow-2xs">
            <Calendar className="w-3.5 h-3.5 text-[#5b4fe9]" />
            <select
              id="trends-date-range"
              name="dateRange"
              aria-label="Date range filter"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value as DateRangeKey)}
              className="bg-transparent text-xs font-bold text-[#0f172a] focus:outline-none cursor-pointer"
            >
              <option value="6m">Last 6 Months</option>
              <option value="3m">Last 3 Months</option>
              <option value="1m">Last 30 Days</option>
              <option value="all">All Time</option>
            </select>
          </div>

          <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-full bg-white/90 border border-indigo-200/70 shadow-2xs">
            <Users className="w-3.5 h-3.5 text-[#5b4fe9]" />
            <select
              id="trends-competitor-filter"
              name="companyFilter"
              aria-label="Competitor filter"
              value={companyFilter}
              onChange={(e) => setCompanyFilter(e.target.value)}
              className="bg-transparent text-xs font-bold text-[#0f172a] focus:outline-none cursor-pointer"
            >
              <option value="all">All Competitors</option>
              {competitorOptions.map((comp) => (
                <option key={comp} value={comp}>
                  {comp}
                </option>
              ))}
            </select>
          </div>
        </div>
      </motion.header>

      {partialWarning && !error && (
        <div className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-amber-50/90 border border-amber-200 text-xs font-semibold text-amber-800">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{partialWarning}</span>
        </div>
      )}

      {error ? (
        <PrismEmptyState
          title="Could Not Load Market Trends"
          description={error}
          actionText="Retry"
          onAction={loadData}
        />
      ) : trends.length === 0 && events.length === 0 ? (
        <PrismEmptyState
          title="No Trends or Market Events Yet"
          description={`PrismIQ has not detected trends or market events for ${targetCompany} yet. Trigger a Sweep to populate live intelligence.`}
          actionText="Go to Overview"
          actionHref="/app"
        />
      ) : (
        <>
          {/* Row 1: 1. Emerging Trends (8 cols) + 2. Momentum Leaders (4 cols) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            {/* 1. Emerging Trends Streamgraph */}
            <motion.div
              initial={prefersReduced ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.26 }}
              className="lg:col-span-8 app-card p-5 flex flex-col justify-between"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
                <div className="flex items-center gap-2">
                  <span className="w-7 h-7 rounded-xl bg-indigo-50 text-[#5b4fe9] flex items-center justify-center shrink-0">
                    <Sparkles className="w-4 h-4" />
                  </span>
                  <div>
                    <h2 className="text-sm font-extrabold text-[#0f172a]">
                      Emerging Trends
                    </h2>
                    <p className="text-[11px] text-[#64748b]">
                      Rising themes across the market
                    </p>
                  </div>
                </div>

                {/* Interactive Theme Legend */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {emergingSeries.themesWithGrowth.map((th) => {
                    const isActive = activeThemeId === th.id;
                    return (
                      <button
                        key={th.id}
                        type="button"
                        onClick={() =>
                          setActiveThemeId(isActive ? null : th.id)
                        }
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all cursor-pointer ${isActive
                            ? "bg-[#0f172a] text-white border-[#0f172a]"
                            : "bg-white/80 text-[#334155] border-indigo-100 hover:bg-white"
                          }`}
                      >
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{ backgroundColor: th.color }}
                        />
                        <span>{th.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {emergingSeries.buckets.length === 0 ? (
                <div className="py-16 text-center text-xs text-[#64748b]">
                  No timeline signal data in the selected window.
                </div>
              ) : (
                <EChart
                  option={emergingStreamOption}
                  onChartClick={handleStreamClick}
                  className="w-full h-[250px]"
                  ariaLabel="Emerging Trends streamgraph"
                />
              )}
            </motion.div>

            {/* 2. Momentum Leaders */}
            <MomentumLeadersCard
              leaders={leaders}
              selectedCompanyFilter={companyFilter}
              onSelectCompany={setCompanyFilter}
            />
          </div>

          {/* Row 2: 3. Company vs Theme Activity Heatmap */}
          <CompanyThemeHeatmapCard
            matrix={heatmapMatrix}
            onOpenEvidence={openEvidence}
          />

          {/* Row 3: Storyline Landscape (4. Strategic Trend Bubble Matrix + 5. Active Storylines) */}
          <motion.section
            initial={prefersReduced ? false : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, delay: 0.12 }}
            className="app-card p-5 space-y-4"
          >
            <div className="flex items-center gap-2.5 pb-2 border-b border-indigo-100/70">
              <span className="w-7 h-7 rounded-xl bg-indigo-50 text-[#5b4fe9] flex items-center justify-center">
                <Share2 className="w-4 h-4" />
              </span>
              <div>
                <h2 className="text-sm font-extrabold text-[#0f172a]">
                  Storyline Landscape
                </h2>
                <p className="text-[11px] text-[#64748b]">
                  Explore how market themes are developing and which competitors are shaping them.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
              {/* 4. Strategic Trend Bubble Matrix */}
              <div className="lg:col-span-7 flex flex-col justify-between rounded-2xl bg-white/65 border border-indigo-100/80 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <h3 className="text-sm font-extrabold text-[#0f172a]">
                    Strategic Trend Bubble Matrix
                  </h3>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {MOMENTUM_LEGEND.map((item) => {
                      const active = momentumFilter === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() =>
                            setMomentumFilter(active ? "all" : item.key)
                          }
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border transition-all cursor-pointer ${active
                              ? "bg-[#0f172a] text-white border-[#0f172a]"
                              : "bg-white text-[#475569] border-indigo-100 hover:border-indigo-300"
                            }`}
                        >
                          <span className={`w-2 h-2 rounded-full ${item.dot}`} />
                          <span>{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {scopedTrends.length === 0 ? (
                  <div className="py-16 text-center text-xs text-[#64748b]">
                    No storylines match the active competitor filter.
                  </div>
                ) : (
                  <EChart
                    option={referenceBubbleOption}
                    onChartClick={handleBubbleClick}
                    className="w-full h-[290px]"
                    ariaLabel="Strategic Trend Bubble Matrix"
                  />
                )}
              </div>

              {/* 5. Active Storylines */}
              <ActiveStorylinesList
                trends={bubbleFilteredTrends}
                selectedTrendId={effectiveSelectedTrendId}
                onSelectTrend={setSelectedTrendId}
                events={scopedEvents}
                onOpenEvidence={openEvidence}
              />
            </div>
          </motion.section>

          {/* Row 4: 6. Significant Market Events Timeline */}
          <SignificantMarketEventsCard
            events={significantEventsData.milestones}
            axisLabels={significantEventsData.axisLabels}
            onOpenEvidence={openEvidence}
          />
        </>
      )}
    </div>
  );
}
