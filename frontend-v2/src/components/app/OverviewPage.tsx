"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  Users,
  Calendar,
  ShieldAlert,
  Zap,
  ChevronRight,
  ChevronDown,
  Star,
  BarChart2,
  Lightbulb,
  ArrowRight,
  TrendingUp,
  Sparkles,
  CheckCircle2,
  Info,
  Rocket,
  Eye,
  RefreshCw,
  Filter,
  X,
  FileSearch,
} from "lucide-react";
import { useWorkspace, useAppEvidence } from "./AppShell";
import { IntelligenceLoadingOrb } from "./IntelligenceLoadingOrb";
import { FloatingPipelineIndicator } from "./FloatingPipelineIndicator";
import { IntelligenceSourcesCard, type SourceFetchErrors } from "./IntelligenceSourcesCard";
import { EChart, type EChartClickParams } from "@/components/ui/EChart";
import { partitionFeedbackRecords } from "@/lib/intelligence-sources";
import { buildOverviewPatterns, getMomentumTheme } from "@/lib/trends-helpers";
import { buildEmergingStreamOption } from "@/lib/echarts-trends";
import {
  type DateRangeKey,
  type StreamEventCallout,
  buildEmergingTrendsSeries,
  extractWorkspaceThemes,
  filterEventsByWindow,
  filterTrendsByCompany,
  getEventTimestampMs,
} from "@/lib/trends-analytics";
import { parseBriefMarkdown, getImpactfulExecutiveSummary } from "@/lib/briefParser";
import { formatRelativeTime } from "@/lib/timeUtils";
import { formatCompanyBadgeLines } from "@/lib/company-badge";
import {
  fetchOverview,
  fetchTrends,
  fetchEvents,
  fetchLatestBrief,
  fetchCrmWinLossSummary,
  fetchCustomerFeedback,
  fetchCustomerThemes,
  fetchIngestionJob,
  importCrmDealsCsv,
  submitFieldIntel,
  triggerPumbleSync,
  triggerReviewCollection,
  uploadReviewCsv,
  updateNextBestActionStatus,
  type OverviewPayload,
  type OverviewExecutiveSummary,
  type OverviewIntelligenceCoverage,
  type OverviewAttentionItem,
  type OverviewNextBestAction,
  type ConsolidatedEventRecord,
  type BriefDetail,
  type CrmWinLossSummary,
  type CustomerFeedbackRecord,
  type CustomerFeedbackTheme,
  type TrendRecord,
} from "@/lib/api";

const DATE_RANGE_OPTIONS = [
  { value: "1m", label: "Last 30 Days" },
  { value: "3m", label: "Last 3 Months" },
  { value: "6m", label: "Last 6 Months" },
  { value: "1y", label: "Last 12 Months" },
  { value: "all", label: "All Time" },
] as const;

function getCompetitorMonogramStyle(name: string): string {
  const styles = [
    "bg-indigo-50 text-[#4338ca] border-indigo-200/80",
    "bg-amber-50 text-amber-800 border-amber-200/80",
    "bg-sky-50 text-sky-800 border-sky-200/80",
    "bg-emerald-50 text-emerald-800 border-emerald-200/80",
    "bg-rose-50 text-rose-800 border-rose-200/80",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return styles[hash % styles.length];
}

function ImpactPill({ level }: { level: string }) {
  const norm = (level || "Medium").toLowerCase();
  if (norm === "high" || norm === "critical") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#ffe4e6] text-[#e11d48] border border-[#fecdd3] shrink-0">
        High Impact
      </span>
    );
  }
  if (norm === "low") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-50 text-sky-600 border border-sky-200/80 shrink-0">
        Low
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#fef3c7] text-[#d97706] border border-[#fde68a] shrink-0">
      Medium
    </span>
  );
}

function ActionPriorityPill({ level }: { level: string }) {
  const norm = (level || "Medium").toLowerCase();
  if (norm === "critical" || norm === "high") {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#ffe4e6] text-[#e11d48] border border-[#fecdd3] shrink-0">
        {norm === "critical" ? "Critical" : "High Priority"}
      </span>
    );
  }
  if (norm === "low") {
    return (
      <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-50 text-sky-600 border border-sky-200/80 shrink-0">
        Watch
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#fef3c7] text-[#d97706] border border-[#fde68a] shrink-0">
      Medium Priority
    </span>
  );
}

function KpiDeltaBadge({
  delta,
  trend,
  variant = "neutral",
}: {
  delta: string;
  trend?: string;
  variant?: "green" | "rose" | "neutral";
}) {
  const isUp = trend === "up";
  const isDown = trend === "down";
  const cls =
    variant === "rose" && isUp
      ? "bg-rose-50 text-rose-600 border-rose-200/70"
      : isUp || variant === "green"
        ? "bg-emerald-50 text-emerald-700 border-emerald-200/70"
        : isDown
          ? "bg-amber-50 text-amber-700 border-amber-200/70"
          : "bg-indigo-50/70 text-[#475569] border-indigo-100";

  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border shrink-0 ${cls}`}
    >
      {isUp && <span aria-hidden="true">↑</span>}
      {isDown && <span aria-hidden="true">↓</span>}
      <span>{delta}</span>
    </span>
  );
}

export function OverviewPage() {
  const {
    targetCompany,
    tenantId,
    config,
    pipeline,
    pipelineSyncVersion,
    pipelineJustCompleted,
    triggerSweep,
    isSweeping,
  } = useWorkspace();
  const { openEvidence } = useAppEvidence();
  const prefersReduced = useReducedMotion();

  // Executive context filters (competitor filter automatically scopes to active tenantId)
  const [dateRange, setDateRange] = React.useState<DateRangeKey>("6m");
  const [competitorSelection, setCompetitorSelection] = React.useState<{
    tenantId?: string;
    competitor: string;
  }>({ tenantId, competitor: "ALL" });

  const selectedCompetitor =
    competitorSelection.tenantId === tenantId ? competitorSelection.competitor : "ALL";
  const setSelectedCompetitor = (competitor: string) =>
    setCompetitorSelection({ tenantId, competitor });

  const [overview, setOverview] = React.useState<OverviewPayload | null>(null);
  const [liveTrends, setLiveTrends] = React.useState<TrendRecord[]>([]);
  const [events, setEvents] = React.useState<ConsolidatedEventRecord[]>([]);
  const [latestBrief, setLatestBrief] = React.useState<BriefDetail | null>(null);
  const [crmSummary, setCrmSummary] = React.useState<CrmWinLossSummary | null>(null);
  const [feedbackRecords, setFeedbackRecords] = React.useState<CustomerFeedbackRecord[]>([]);
  const [feedbackThemes, setFeedbackThemes] = React.useState<CustomerFeedbackTheme[]>([]);
  const [sourceErrors, setSourceErrors] = React.useState<SourceFetchErrors>({});
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // Interactive states
  const [activeThemeId, setActiveThemeId] = React.useState<string | null>(null);
  const [selectedAction, setSelectedAction] = React.useState<OverviewNextBestAction | null>(null);
  const [actionBusy, setActionBusy] = React.useState(false);

  // Inline source actions state
  const [intelText, setIntelText] = React.useState("");
  const [intelCompetitor, setIntelCompetitor] = React.useState("");
  const [intelSubmitting, setIntelSubmitting] = React.useState(false);
  const [pumbleSyncing, setPumbleSyncing] = React.useState(false);
  const [crmUploading, setCrmUploading] = React.useState(false);
  const [reviewCollecting, setReviewCollecting] = React.useState(false);
  const [reviewUploading, setReviewUploading] = React.useState(false);
  const [reviewCompanyInput, setReviewCompanyInput] = React.useState("");
  const [sourceToast, setSourceToast] = React.useState<string | null>(null);

  const loadAll = React.useCallback(async (withLoader = false) => {
    if (!tenantId) return;
    if (withLoader) setLoading(true);
    const compParam = selectedCompetitor !== "ALL" ? selectedCompetitor : undefined;
    try {
      setError(null);
      const [ovRes, trendsRes, eventsRes, briefRes, crmRes, fbRes, thRes] = await Promise.allSettled([
        fetchOverview(targetCompany, dateRange, tenantId, compParam),
        fetchTrends({ limit: 50, tenantId, target_company: targetCompany, company: compParam }),
        fetchEvents({ limit: 150, tenantId, target_company: targetCompany }),
        fetchLatestBrief(tenantId),
        fetchCrmWinLossSummary(tenantId),
        fetchCustomerFeedback(compParam, undefined, undefined, tenantId),
        fetchCustomerThemes(compParam, undefined, tenantId),
      ]);

      if (ovRes.status === "fulfilled") {
        setOverview(ovRes.value);
      } else {
        setError("Failed to load live workspace overview.");
      }

      if (trendsRes.status === "fulfilled") {
        setLiveTrends(trendsRes.value.trends || []);
      } else {
        setLiveTrends([]);
      }

      if (eventsRes.status === "fulfilled") {
        setEvents(eventsRes.value.events || []);
      } else {
        setEvents([]);
      }

      if (briefRes.status === "fulfilled") {
        setLatestBrief(briefRes.value);
      } else {
        setLatestBrief(null);
      }

      const nextErrors: SourceFetchErrors = {};
      if (crmRes.status === "fulfilled") {
        setCrmSummary(crmRes.value);
      } else {
        nextErrors.crm = "Unable to load CRM win/loss summary.";
      }
      if (fbRes.status === "fulfilled") {
        setFeedbackRecords(fbRes.value.feedback || []);
      } else {
        nextErrors.feedback = "Unable to load field and review records.";
      }
      if (thRes.status === "fulfilled") {
        setFeedbackThemes(thRes.value.themes || []);
      } else {
        nextErrors.themes = "Unable to load review themes.";
      }
      setSourceErrors(nextErrors);
    } finally {
      setLoading(false);
    }
  }, [targetCompany, tenantId, dateRange, selectedCompetitor]);

  React.useEffect(() => {
    const t = setTimeout(() => {
      void loadAll(true);
    }, 0);
    return () => clearTimeout(t);
  }, [loadAll, pipelineSyncVersion]);

  const patterns = React.useMemo(
    () => buildOverviewPatterns(liveTrends, overview?.emerging_strategic_patterns || []),
    [liveTrends, overview?.emerging_strategic_patterns]
  );

  // Scoped datasets & Emerging Trends streamgraph data (matching TrendsPage)
  const companyFilterKey = selectedCompetitor === "ALL" ? "all" : selectedCompetitor;
  const scopedEvents = React.useMemo(
    () => filterEventsByWindow(events, dateRange, companyFilterKey),
    [events, dateRange, companyFilterKey]
  );

  const scopedTrends = React.useMemo(
    () => filterTrendsByCompany(liveTrends, companyFilterKey),
    [liveTrends, companyFilterKey]
  );

  const themes = React.useMemo(
    () => extractWorkspaceThemes(scopedTrends, scopedEvents),
    [scopedTrends, scopedEvents]
  );

  const emergingSeries = React.useMemo(
    () => buildEmergingTrendsSeries(scopedEvents, themes, dateRange),
    [scopedEvents, themes, dateRange]
  );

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

  const handleStreamClick = React.useCallback(
    (params: EChartClickParams) => {
      const d = params.data as { callout?: StreamEventCallout } | undefined;
      if (d?.callout?.event) {
        const ev = d.callout.event;
        openEvidence({
          id: ev.event_id,
          company_name: ev.company_name,
          title: ev.title,
          why_it_matters:
            ev.why_it_matters ||
            ev.event_summary ||
            "Corroborated market movement plotted on Emerging Trends.",
          raw_excerpt: ev.raw_excerpt || ev.title,
          url: ev.url,
          source: (ev.contributing_sources && ev.contributing_sources[0]) || "News",
          published_at: ev.published_at || ev.latest_detected_at || "",
          confidence: ev.confidence || "High",
          tier: ev.tier || "Must-Know",
          corroboration_count: ev.corroboration_count || 1,
          contributing_sources: ev.contributing_sources,
        });
      }
    },
    [openEvidence]
  );

  const { fieldRecords, reviewRecords } = React.useMemo(
    () => partitionFeedbackRecords(feedbackRecords),
    [feedbackRecords]
  );

  const pollJobUntilDone = React.useCallback(
    async (jobId: string) => {
      for (let i = 0; i < 15; i++) {
        await new Promise((r) => setTimeout(r, 800));
        try {
          const res = await fetchIngestionJob(jobId, tenantId);
          if (["completed", "partial_failed", "failed"].includes(res.job.status)) {
            return res.job;
          }
        } catch {
          break;
        }
      }
      return null;
    },
    [tenantId]
  );

  const handleSubmitFieldIntel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (intelText.trim().length < 10) {
      setSourceToast("Please enter at least 10 characters.");
      return;
    }
    setIntelSubmitting(true);
    setSourceToast(null);
    try {
      const res = await submitFieldIntel(
        {
          text: intelText.trim(),
          competitor_name: intelCompetitor.trim() || undefined,
        },
        tenantId
      );
      setIntelText("");
      setIntelCompetitor("");
      const stagedCount = (res.staged_candidates || []).length;
      setSourceToast(
        stagedCount > 0
          ? `Captured & staged ${stagedCount} emerging competitor candidate.`
          : "Field intel captured and classified."
      );
      await loadAll();
    } catch (err: unknown) {
      setSourceToast(err instanceof Error ? err.message : "Failed to submit field intel.");
    } finally {
      setIntelSubmitting(false);
    }
  };

  const handlePumbleSync = async () => {
    setPumbleSyncing(true);
    setSourceToast(null);
    try {
      const res = await triggerPumbleSync(tenantId);
      if (res.status === "skipped") {
        setSourceToast("Pumble channel not configured yet — add it in Settings > Delivery.");
      } else {
        setSourceToast(`Pumble synced: ${res.ingested || 0} new, ${res.duplicates || 0} duplicates.`);
        await loadAll();
      }
    } catch (err: unknown) {
      setSourceToast(err instanceof Error ? err.message : "Pumble sync failed.");
    } finally {
      setPumbleSyncing(false);
    }
  };

  const handleCrmUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCrmUploading(true);
    setSourceToast(null);
    try {
      const res = await importCrmDealsCsv(file, tenantId);
      const job = await pollJobUntilDone(res.job_id);
      setSourceToast(
        job
          ? `CRM import ${job.status}: ${job.processed_rows} deals processed.`
          : `CRM import queued (${res.total_rows} rows).`
      );
      await loadAll();
    } catch (err: unknown) {
      setSourceToast(err instanceof Error ? err.message : "CRM import failed.");
    } finally {
      setCrmUploading(false);
      e.target.value = "";
    }
  };

  const handleReviewUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setReviewUploading(true);
    setSourceToast(null);
    try {
      const res = await uploadReviewCsv(file, reviewCompanyInput.trim() || undefined, tenantId);
      if (res.job_id) {
        const job = await pollJobUntilDone(res.job_id);
        setSourceToast(
          job
            ? `Review CSV ${job.status}: ${job.processed_rows} saved, ${job.duplicate_rows} duplicates.`
            : `Review CSV queued (${res.parsed_records_count} rows).`
        );
      } else {
        setSourceToast(`Uploaded ${res.parsed_records_count} review rows.`);
      }
      await loadAll();
    } catch (err: unknown) {
      setSourceToast(err instanceof Error ? err.message : "Review upload failed.");
    } finally {
      setReviewUploading(false);
      e.target.value = "";
    }
  };

  const handleCollectReviews = async () => {
    setReviewCollecting(true);
    setSourceToast(null);
    try {
      const comps = reviewCompanyInput.trim() ? [reviewCompanyInput.trim()] : undefined;
      const res = await triggerReviewCollection(tenantId, comps, true);
      setSourceToast(`Collected ${res.processed_rows || 0} new reviews (${res.duplicate_rows || 0} duplicates).`);
      await loadAll();
    } catch (err: unknown) {
      setSourceToast(err instanceof Error ? err.message : "Review collection failed.");
    } finally {
      setReviewCollecting(false);
    }
  };

  const handleTransitionAction = async (status: "accepted" | "completed" | "dismissed") => {
    if (!selectedAction) return;
    setActionBusy(true);
    try {
      await updateNextBestActionStatus(
        selectedAction.id,
        { status, notes: "Updated from Overview", user_id: "analyst" },
        tenantId
      );
      setSelectedAction(null);
      await loadAll();
    } finally {
      setActionBusy(false);
    }
  };

  const handleInspectAttentionEvidence = (item: OverviewAttentionItem) => {
    openEvidence({
      id: item.id,
      title: item.title,
      company_name: item.competitor,
      source: item.contributing_sources?.[0] || "Market Signal",
      url: item.url,
      published_at: item.published_at || item.date,
      raw_excerpt: item.raw_excerpt || item.description,
      why_it_matters: item.why_it_matters || item.description,
      confidence: item.confidence || "Medium",
      tier: item.impact_level === "High" ? "Must-Know" : item.impact_level === "Medium" ? "Should-Know" : "Nice-to-Know",
      corroboration_count: item.sources_count || 1,
      contributing_sources: item.contributing_sources,
    });
  };

  const displayCompany = overview?.target_company || targetCompany;
  const allCompetitors = React.useMemo(() => {
    if (overview?.all_competitors && overview.all_competitors.length > 0) {
      return overview.all_competitors;
    }
    return (overview?.competitive_landscape?.competitors || []).filter(
      (c) => c.toLowerCase() !== displayCompany.toLowerCase()
    );
  }, [overview, displayCompany]);

  const metrics = overview?.metrics;
  const kpiCompetitors = metrics?.tracked_competitors?.value ?? 0;
  const kpiEvents = metrics?.verified_events?.value ?? 0;
  const kpiPriority = metrics?.high_priority_developments?.value ?? 0;
  const kpiActions = metrics?.pending_actions?.value ?? 0;

  const attentionItems = React.useMemo(
    () => (overview?.what_deserves_attention || []).slice(0, 3),
    [overview]
  );
  const nbaItems = React.useMemo(
    () => (overview?.next_best_actions || []).slice(0, 3),
    [overview]
  );

  // Derive resilient Executive Summary from live backend summary, latest brief, events, or actions
  const execSummary: OverviewExecutiveSummary = React.useMemo(() => {
    if (overview?.executive_summary?.has_summary) {
      return overview.executive_summary;
    }

    if (latestBrief?.content) {
      const parsed = parseBriefMarkdown(latestBrief.content);
      const impactful = getImpactfulExecutiveSummary(parsed, displayCompany);
      if (impactful.hasSubstantiveInsights) {
        const topDec = impactful.takeaways[0];
        return {
          headline: impactful.headlineNarrative,
          why_it_matters:
            topDec?.strategicImpact ||
            attentionItems[0]?.why_it_matters ||
            attentionItems[0]?.description ||
            "",
          what_to_do_next:
            nbaItems[0]?.description ||
            nbaItems[0]?.title ||
            impactful.executiveAction,
          source_brief_id: latestBrief.id,
          source_brief_date: latestBrief.date,
          has_summary: true,
        };
      }
    }

    const rankedScoped = [...scopedEvents].sort((a, b) => {
      const tierScore = (t?: string) => {
        const l = (t || "").toLowerCase();
        if (l.includes("critical") || l.includes("must")) return 4;
        if (l === "high") return 3;
        if (l.includes("should") || l === "medium") return 2;
        return 1;
      };
      const td = tierScore(b.tier) - tierScore(a.tier);
      if (td !== 0) return td;
      return (b.corroboration_count || 1) - (a.corroboration_count || 1);
    });

    const leadEv = rankedScoped[0];
    const secondEv = rankedScoped.find(
      (e) => e.company_name.toLowerCase() !== leadEv?.company_name.toLowerCase()
    );

    if (leadEv || attentionItems.length > 0 || nbaItems.length > 0) {
      const headline = leadEv
        ? secondEv
          ? `${leadEv.company_name} drove a key shift (${leadEv.title}), while ${secondEv.company_name} advanced (${secondEv.title}) across ${kpiEvents || scopedEvents.length} verified developments.`
          : `${leadEv.company_name}: ${leadEv.title} — leading ${kpiEvents || scopedEvents.length} verified developments.`
        : attentionItems[0]
          ? `${attentionItems[0].competitor}: ${attentionItems[0].title}.`
          : nbaItems[0]?.title || "";

      const whyItMatters =
        leadEv?.why_it_matters ||
        attentionItems[0]?.why_it_matters ||
        attentionItems[0]?.description ||
        (feedbackThemes[0]
          ? `${feedbackThemes[0].company_name}: ${feedbackThemes[0].theme_title} (${feedbackThemes[0].occurrence_count} mentions).`
          : `${kpiPriority || rankedScoped.length} priority developments tracked across ${allCompetitors.length || kpiCompetitors} competitors.`);

      const whatToDoNext =
        nbaItems[0]?.description ||
        nbaItems[0]?.title ||
        `Review ${leadEv?.company_name || attentionItems[0]?.competitor || "competitor"} intelligence and execute counter-actions.`;

      return {
        headline,
        why_it_matters: whyItMatters,
        what_to_do_next: whatToDoNext,
        has_summary: Boolean(headline),
      };
    }

    return {
      headline: "",
      why_it_matters: "",
      what_to_do_next: "",
      has_summary: false,
    };
  }, [
    overview,
    latestBrief,
    displayCompany,
    attentionItems,
    nbaItems,
    scopedEvents,
    kpiEvents,
    kpiPriority,
    kpiCompetitors,
    allCompetitors,
    feedbackThemes,
  ]);

  // Latest event timestamp for resilient sync freshness & coverage fallback
  const latestEventIso = React.useMemo(() => {
    let maxMs = 0;
    let best: string | null = null;
    for (const ev of scopedEvents) {
      const ms = getEventTimestampMs(ev);
      if (ms > maxMs) {
        maxMs = ms;
        best = ev.latest_detected_at || ev.published_at || ev.published_timestamp || null;
      }
    }
    return best;
  }, [scopedEvents]);

  // Resilient coverage object (uses backend coverage when available, else computes from live fetched data)
  const effectiveCoverage: OverviewIntelligenceCoverage = React.useMemo(() => {
    if (overview?.intelligence_coverage) {
      return overview.intelligence_coverage;
    }
    const channels = Array.from(
      new Set(
        scopedEvents.flatMap((e) => e.contributing_sources || []).filter(Boolean)
      )
    );
    const coveredSet = new Set(
      scopedEvents
        .map((e) => (e.company_name || "").toLowerCase())
        .filter((c) => allCompetitors.some((r) => r.toLowerCase() === c))
    );
    const totalRivals = allCompetitors.length || kpiCompetitors;
    const corroborated = scopedEvents.filter(
      (e) => (e.corroboration_count || 1) >= 2 || (e.confidence || "").toLowerCase() === "high"
    ).length;
    const activeStreams =
      Math.min(3, channels.length) +
      (fieldRecords.length > 0 ? 1 : 0) +
      ((crmSummary?.total_deals || 0) + reviewRecords.length > 0 ? 1 : 0);

    const score =
      scopedEvents.length === 0 && totalRivals === 0
        ? 0
        : Math.min(
          100,
          Math.round((coveredSet.size / Math.max(totalRivals, 1)) * 40) +
          Math.round((corroborated / Math.max(scopedEvents.length, 1)) * 35) +
          Math.min(25, activeStreams * 5)
        );

    return {
      status: pipeline?.is_active ? "syncing" : score > 0 ? "active" : "awaiting_sync",
      status_label: pipeline?.is_active
        ? "Syncing Active"
        : score > 0
          ? "All Systems Active"
          : "Awaiting First Sync",
      external: {
        sources_count: channels.length,
        signals_count: scopedEvents.reduce((s, e) => s + Math.max(1, e.corroboration_count || 1), 0),
        channels,
        last_updated: latestEventIso,
      },
      internal: {
        insights_count: fieldRecords.length,
        field_notes_count: fieldRecords.length,
        documents_count: 0,
        last_updated: fieldRecords[0]?.created_at || null,
      },
      crm_and_reviews: {
        deals_count: crmSummary?.total_deals || 0,
        reviews_count: reviewRecords.length,
        themes_count: feedbackThemes.length,
        total_count: (crmSummary?.total_deals || 0) + reviewRecords.length,
        last_updated: reviewRecords[0]?.created_at || null,
      },
      coverage_quality: {
        score,
        covered_competitors: coveredSet.size,
        total_competitors: totalRivals,
        corroborated_events: corroborated,
        active_streams: activeStreams,
        delta_label:
          totalRivals > 0 ? `${coveredSet.size}/${totalRivals} rivals covered` : `${channels.length} channels`,
      },
    };
  }, [
    overview,
    scopedEvents,
    allCompetitors,
    kpiCompetitors,
    fieldRecords,
    crmSummary,
    reviewRecords,
    feedbackThemes,
    pipeline,
    latestEventIso,
  ]);

  if (loading && !overview) {
    return (
      <IntelligenceLoadingOrb
        mode="compact"
        targetCompany={targetCompany}
        label="Synchronizing Competitive Intelligence..."
        subtitle="Loading live signals, executive summary, CRM attribution, and trends."
      />
    );
  }

  const syncIso =
    pipeline?.completed_at ||
    pipeline?.updated_at ||
    overview?.sync_status?.last_synced_at ||
    latestEventIso ||
    null;
  const syncFormatted = syncIso ? formatRelativeTime(syncIso) : null;
  const isSweepRunning = Boolean(isSweeping || pipeline?.is_active || overview?.sync_status?.is_active);
  const hasCompetitors =
    Boolean(config?.has_competitors || (config?.competitors && config.competitors.length > 0)) ||
    allCompetitors.length > 0 ||
    kpiCompetitors > 0;

  return (
    <div className="space-y-5 pb-8">
      <FloatingPipelineIndicator
        pipeline={pipeline}
        justCompleted={pipelineJustCompleted}
        targetCompany={targetCompany}
      />

      {error && (
        <div className="app-card px-4 py-3 text-xs font-semibold text-rose-600 border-rose-200/80">
          {error}
        </div>
      )}

      {/* =================================================================== */}
      {/* 01 · Executive context — Company Overview Header                    */}
      {/* =================================================================== */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        aria-label="Company Overview Header"
        className="pt-1 flex flex-col xl:flex-row xl:items-end justify-between gap-4"
      >
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/85 border border-indigo-200/60 backdrop-blur-md shadow-2xs">
            <Sparkles className="w-3 h-3 text-[#5b4fe9]" />
            <span className="text-[10px] font-extrabold tracking-widest uppercase text-[#5b4fe9]">
              {overview?.headline_badge || "Competitive Intelligence"}
            </span>
          </div>
          <h1
            className="text-3xl sm:text-[2.25rem] font-extrabold tracking-tight text-[#0f172a] leading-tight"
            suppressHydrationWarning
          >
            <span>{displayCompany}</span>
            <span className="text-[#94a3b8] font-normal mx-2">•</span>
            <span className="app-gradient-text">Overview</span>
          </h1>
          <p className="text-sm text-[#64748b] max-w-2xl">
            {overview?.headline_subtitle ||
              `Real-time insights into ${displayCompany}'s competitive landscape and strategic opportunities.`}
          </p>
        </div>

        {/* Context Controls: Competitor Scope · Date Range · Sync Status · Sweep */}
        {hasCompetitors && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Selected Competitor Dropdown */}
          <div className="relative inline-flex items-center">
            <Filter className="w-3.5 h-3.5 text-[#5b4fe9] absolute left-3 pointer-events-none" />
            <select
              id="overview-competitor-filter"
              name="competitorFilter"
              aria-label="Filter by competitor"
              value={selectedCompetitor}
              onChange={(e) => setSelectedCompetitor(e.target.value)}
              className="appearance-none pl-8 pr-8 py-2 rounded-full border border-white/80 bg-white/85 hover:bg-white text-xs font-bold text-[#0f172a] shadow-2xs backdrop-blur-md cursor-pointer focus:outline-none focus:border-[#5b4fe9]"
            >
              <option value="ALL">
                All Competitors ({allCompetitors.length})
              </option>
              {allCompetitors.map((comp) => (
                <option key={comp} value={comp}>
                  {comp}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-[#64748b] absolute right-2.5 pointer-events-none" />
          </div>

          {/* Date Range Dropdown */}
          <div className="relative inline-flex items-center">
            <Calendar className="w-3.5 h-3.5 text-[#5b4fe9] absolute left-3 pointer-events-none" />
            <select
              id="overview-date-range"
              name="dateRange"
              aria-label="Select date range"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value as DateRangeKey)}
              className="appearance-none pl-8 pr-8 py-2 rounded-full border border-white/80 bg-white/85 hover:bg-white text-xs font-bold text-[#0f172a] shadow-2xs backdrop-blur-md cursor-pointer focus:outline-none focus:border-[#5b4fe9]"
            >
              {DATE_RANGE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <ChevronDown className="w-3.5 h-3.5 text-[#64748b] absolute right-2.5 pointer-events-none" />
          </div>

          {/* Real Synchronization Status */}
          <div
            title={syncFormatted ? syncFormatted.full : "No pipeline run recorded yet"}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-full border border-white/80 bg-white/85 text-xs font-semibold text-[#475569] shadow-2xs backdrop-blur-md"
          >
            <span
              className={`w-2 h-2 rounded-full ${isSweepRunning
                ? "bg-amber-500 animate-pulse"
                : syncFormatted
                  ? "bg-emerald-500"
                  : "bg-slate-400"
                }`}
            />
            <span>
              {isSweepRunning
                ? `Syncing ${pipeline?.completed_companies || 0}/${pipeline?.total_companies || allCompetitors.length || "?"}`
                : syncFormatted
                  ? `Synced · ${syncFormatted.relative}`
                  : "Awaiting Sync"}
            </span>
          </div>

          {/* Sweep Trigger */}
          <button
            type="button"
            onClick={triggerSweep}
            disabled={isSweepRunning}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-indigo-200/80 bg-white/90 hover:bg-white text-xs font-bold text-[#0f172a] shadow-2xs backdrop-blur-md transition-all disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#5b4fe9] ${isSweepRunning ? "animate-spin" : ""}`} />
            <span>{isSweepRunning ? "Sweeping" : "Sweep"}</span>
          </button>
        </div>
        )}
      </motion.section>

      {!hasCompetitors ? (
        <motion.section
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.25, delay: 0.04, ease: [0.16, 1, 0.3, 1] }}
          aria-label="Competitor Selection Required"
          className="app-card p-8 sm:p-10 text-center max-w-2xl mx-auto mt-6 space-y-5"
        >
          <div className="w-14 h-14 rounded-2xl bg-indigo-50 border border-indigo-200/70 flex items-center justify-center mx-auto">
            <Users className="w-7 h-7 text-[#5b4fe9]" />
          </div>
          <div className="space-y-2">
            <h2 className="text-xl font-extrabold text-[#0f172a] tracking-tight">
              Select competitors for {displayCompany} first
            </h2>
            <p className="text-sm text-[#64748b] max-w-md mx-auto leading-relaxed">
              Your workspace does not have any confirmed competitors yet. Choose at least one competitor to unlock your Overview dashboard and run your first intelligence Sweep.
            </p>
          </div>
          <div className="pt-1 flex items-center justify-center">
            <Link
              href="/app/competitors"
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-sm font-bold shadow-sm transition-colors"
            >
              <Users className="w-4 h-4" />
              <span>Select Competitors</span>
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </motion.section>
      ) : (
        <>

      {/* =================================================================== */}
      {/* 02 · Market snapshot — Competitive Intelligence KPIs                */}
      {/* =================================================================== */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.04, ease: [0.16, 1, 0.3, 1] }}
        aria-label="Competitive Intelligence KPIs"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        {[
          {
            label: "Competitors",
            value: kpiCompetitors,
            delta: metrics?.tracked_competitors?.delta || "0 active",
            trend: metrics?.tracked_competitors?.trend,
            href: "/app/competitors",
            icon: Users,
            tint: "bg-indigo-50 text-[#5b4fe9] border-indigo-100/80",
            deltaVariant: "green" as const,
          },
          {
            label: "Significant Events",
            value: kpiEvents,
            delta: metrics?.verified_events?.delta || "0 events",
            trend: metrics?.verified_events?.trend,
            href: "/app/events",
            icon: Calendar,
            tint: "bg-sky-50 text-sky-600 border-sky-100/80",
            deltaVariant: "green" as const,
          },
          {
            label: "Priority Developments",
            value: kpiPriority,
            delta: metrics?.high_priority_developments?.delta || "0 priority",
            trend: metrics?.high_priority_developments?.trend,
            href: "/app/signals",
            icon: ShieldAlert,
            tint: "bg-rose-50 text-rose-500 border-rose-100/80",
            deltaVariant: "rose" as const,
          },
          {
            label: "Recommended Actions",
            value: kpiActions,
            delta: metrics?.pending_actions?.delta || "0 pending",
            trend: metrics?.pending_actions?.trend,
            href: "/app/actions",
            icon: Zap,
            tint: "bg-amber-50 text-amber-500 border-amber-100/80",
            deltaVariant: "green" as const,
          },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <Link
              key={kpi.label}
              href={kpi.href}
              className="app-card app-card-interactive px-4 py-4 flex items-center justify-between gap-2.5 group"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-10 h-10 rounded-2xl border flex items-center justify-center shrink-0 ${kpi.tint}`}
                >
                  <Icon className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-2xl font-extrabold tracking-tight text-[#0f172a] font-mono leading-none">
                    {kpi.value}
                  </div>
                  <div className="text-[11px] font-semibold text-[#64748b] mt-1 leading-tight">
                    {kpi.label}
                  </div>
                </div>
              </div>
              <div className="flex flex-col items-end gap-1.5 shrink-0">
                <KpiDeltaBadge
                  delta={kpi.delta}
                  trend={kpi.trend}
                  variant={kpi.deltaVariant}
                />
              </div>
            </Link>
          );
        })}
      </motion.section>

      {/* =================================================================== */}
      {/* 03 · What changed? — Executive Intelligence Summary                 */}
      {/* =================================================================== */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
        aria-label="Executive Intelligence Summary"
        className="app-card p-5 space-y-3.5"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#5b4fe9]" />
            <h2 className="text-base font-bold text-[#0f172a]">
              Executive Intelligence Summary
            </h2>
          </div>
          <Link
            href="/app/brief"
            className="text-xs font-semibold text-[#5b4fe9] hover:text-[#4f46e5] inline-flex items-center gap-1"
          >
            <span>View Details</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        {execSummary?.has_summary ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-stretch">
            {/* Most Important Market Changes */}
            <div className="lg:col-span-6 rounded-2xl bg-gradient-to-br from-indigo-50/65 via-white/85 to-white/65 border border-indigo-100/80 p-4 flex items-center gap-3.5">
              <div className="w-11 h-11 rounded-full bg-indigo-100/70 border border-indigo-200/70 flex items-center justify-center text-[#5b4fe9] shrink-0">
                <Lightbulb className="w-5 h-5" />
              </div>
              <p className="text-[13px] font-medium text-[#1e293b] leading-relaxed">
                {execSummary.headline}
              </p>
            </div>

            {/* Emerging Threats / Why It Matters */}
            <div className="lg:col-span-3 rounded-2xl bg-white/80 border border-indigo-100/80 p-4 flex flex-col justify-center space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#0f172a]">
                <Info className="w-4 h-4 text-[#5b4fe9] shrink-0" />
                <span>Why it matters?</span>
              </div>
              <p className="text-xs text-[#475569] leading-relaxed line-clamp-3">
                {execSummary.why_it_matters}
              </p>
            </div>

            {/* Strategic Opportunities / What To Do Next */}
            <div className="lg:col-span-3 rounded-2xl bg-white/80 border border-indigo-100/80 p-4 flex flex-col justify-center space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-[#0f172a]">
                <Rocket className="w-4 h-4 text-[#5b4fe9] shrink-0" />
                <span>What to do next?</span>
              </div>
              <p className="text-xs text-[#475569] leading-relaxed line-clamp-3">
                {execSummary.what_to_do_next}
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl bg-white/65 border border-dashed border-indigo-200/80 px-4 py-5 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-[#64748b]">
              No executive market changes synthesized yet for {displayCompany}. Run a Sweep to analyze competitor activity and generate your executive summary.
            </p>
            <button
              type="button"
              onClick={triggerSweep}
              disabled={isSweepRunning}
              className="px-3.5 py-1.5 rounded-full bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              Run Sweep
            </button>
          </div>
        )}
      </motion.section>

      {/* =================================================================== */}
      {/* 04 · What matters? & 05 · What next?                                */}
      {/* =================================================================== */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.12, ease: [0.16, 1, 0.3, 1] }}
        className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch"
      >
        {/* 04 · What matters? — What Deserves Attention */}
        <div className="lg:col-span-7 app-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3.5">
            <div className="flex items-center gap-2">
              <Star className="w-4 h-4 text-[#5b4fe9]" />
              <h2 className="text-base font-bold text-[#0f172a]">What Deserves Attention</h2>
            </div>
            <Link
              href="/app/signals"
              className="text-xs font-semibold text-[#5b4fe9] hover:text-[#4f46e5] inline-flex items-center gap-1"
            >
              <span>View All</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {attentionItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#64748b] rounded-2xl border border-dashed border-indigo-200/70 bg-white/50">
              No priority signals detected in this window — adjust date range or run a Sweep to collect live intelligence.
            </div>
          ) : (
            <div className="space-y-2.5 flex-1 flex flex-col justify-center">
              {attentionItems.map((item) => {
                const srcCount = item.sources_count || 1;
                const badge = formatCompanyBadgeLines(item.competitor);
                return (
                  <div
                    key={item.id}
                    className="rounded-2xl bg-white/80 hover:bg-white border border-indigo-100/80 px-3.5 py-3 flex items-center justify-between gap-3 transition-all shadow-2xs group"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div
                        title={badge.fullName}
                        aria-label={badge.fullName}
                        className={`w-9 h-9 rounded-full border flex items-center justify-center shrink-0 overflow-hidden ${getCompetitorMonogramStyle(
                          item.competitor || "PR"
                        )}`}
                      >
                        <svg
                          viewBox="0 0 36 36"
                          className="w-full h-full select-none"
                          aria-hidden="true"
                        >
                          {badge.lines.map((line, lineIdx) => {
                            const y =
                              badge.lines.length === 1
                                ? 18
                                : lineIdx === 0
                                  ? 18 - badge.lineGap / 2
                                  : 18 + badge.lineGap / 2;
                            return (
                              <text
                                key={`${line}-${lineIdx}`}
                                x="18"
                                y={y}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fill="currentColor"
                                fontSize={badge.fontSize}
                                fontWeight="700"
                                style={{ letterSpacing: "-0.02em" }}
                              >
                                {line}
                              </text>
                            );
                          })}
                        </svg>
                      </div>
                      <div className="min-w-0 flex-1">
                        <Link
                          href={`/app/intelligence/${encodeURIComponent(item.id)}`}
                          className="text-[13px] font-bold text-[#0f172a] truncate block group-hover:text-[#5b4fe9] transition-colors"
                        >
                          {item.title}
                        </Link>
                        <div className="flex items-center gap-1.5 text-xs text-[#64748b] mt-0.5 min-w-0">
                          <span className="truncate">{item.description}</span>
                          <span className="shrink-0 text-[#cbd5e1]">•</span>
                          <button
                            type="button"
                            onClick={() => handleInspectAttentionEvidence(item)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#5b4fe9] hover:underline shrink-0 cursor-pointer"
                            title="Inspect supporting evidence"
                          >
                            <FileSearch className="w-3 h-3" />
                            <span>
                              {srcCount} {srcCount === 1 ? "source" : "sources"}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <ImpactPill level={item.impact_level} />
                      <Link
                        href={`/app/intelligence/${encodeURIComponent(item.id)}`}
                        aria-label={`Inspect ${item.title}`}
                        className="p-1 text-[#94a3b8] hover:text-[#5b4fe9] transition-colors"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </Link>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 05 · What next? — Next Best Actions */}
        <div className="lg:col-span-5 app-card p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-3.5">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-[#5b4fe9] fill-[#5b4fe9]" />
              <h2 className="text-base font-bold text-[#0f172a]">Next Best Actions</h2>
            </div>
            <Link
              href="/app/actions"
              className="text-xs font-semibold text-[#5b4fe9] hover:text-[#4f46e5] inline-flex items-center gap-1"
            >
              <span>View All</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {nbaItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-[#64748b] rounded-2xl border border-dashed border-indigo-200/70 bg-white/50">
              No pending actions yet. Recommendations appear as signals and CRM deals are analyzed.
            </div>
          ) : (
            <div className="space-y-2.5 flex-1 flex flex-col justify-center">
              {nbaItems.map((act, idx) => {
                const Icon = idx === 0 ? Rocket : idx === 1 ? BarChart2 : Eye;
                const tint =
                  idx === 0
                    ? "bg-indigo-50 text-[#5b4fe9] border-indigo-100"
                    : idx === 1
                      ? "bg-purple-50 text-purple-600 border-purple-100"
                      : "bg-sky-50 text-sky-600 border-sky-100";
                return (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => setSelectedAction(act)}
                    className="w-full text-left rounded-2xl bg-white/80 hover:bg-white border border-indigo-100/80 px-3.5 py-3 flex items-center justify-between gap-3 transition-all shadow-2xs group cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div
                        className={`w-9 h-9 rounded-full border flex items-center justify-center shrink-0 ${tint}`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[13px] font-bold text-[#0f172a] truncate group-hover:text-[#5b4fe9] transition-colors">
                          {act.title}
                        </div>
                        <div className="text-xs text-[#64748b] truncate mt-0.5">
                          {act.description || `${act.department}${act.competitor ? ` · ${act.competitor}` : ""}`}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <ActionPriorityPill level={act.priority_level} />
                      <ChevronRight className="w-4 h-4 text-[#94a3b8] group-hover:text-[#5b4fe9] transition-colors" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </motion.section>

      {/* =================================================================== */}
      {/* 06 · Intelligence coverage & 07 · Market direction                  */}
      {/* =================================================================== */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.16, ease: [0.16, 1, 0.3, 1] }}
        className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch"
      >
        {/* 06 · Intelligence coverage — Intelligence Sources */}
        <IntelligenceSourcesCard
          tenantId={tenantId}
          coverage={effectiveCoverage}
          fieldRecords={fieldRecords}
          reviewRecords={reviewRecords}
          feedbackThemes={feedbackThemes}
          crmSummary={crmSummary}
          sourceErrors={sourceErrors}
          sourceToast={sourceToast}
          intelText={intelText}
          onIntelTextChange={setIntelText}
          intelCompetitor={intelCompetitor}
          onIntelCompetitorChange={setIntelCompetitor}
          intelSubmitting={intelSubmitting}
          onSubmitFieldIntel={handleSubmitFieldIntel}
          pumbleSyncing={pumbleSyncing}
          onPumbleSync={handlePumbleSync}
          crmUploading={crmUploading}
          onCrmUpload={handleCrmUpload}
          reviewCompanyInput={reviewCompanyInput}
          onReviewCompanyInputChange={setReviewCompanyInput}
          reviewCollecting={reviewCollecting}
          onCollectReviews={handleCollectReviews}
          reviewUploading={reviewUploading}
          onReviewUpload={handleReviewUpload}
        />

        {/* 07 · Market direction — Emerging Strategic Patterns (Emerging Trends Streamgraph) */}
        <div className="lg:col-span-7 app-card p-5 flex flex-col justify-between gap-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex items-start gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100/80 flex items-center justify-center text-[#5b4fe9] shrink-0 mt-0.5">
                <Sparkles className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#0f172a]">Emerging Trends</h2>
                <p className="text-xs text-[#64748b]">
                  Rising themes across the market
                </p>
              </div>
            </div>
            <Link
              href="/app/trends"
              className="text-xs font-semibold text-[#5b4fe9] hover:text-[#4f46e5] inline-flex items-center gap-1 shrink-0"
            >
              <span>View Trends</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {/* Interactive Theme Legend matching Trends Page chart */}
          {emergingSeries.themesWithGrowth.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {emergingSeries.themesWithGrowth.map((th) => {
                const isActive = activeThemeId === th.id;
                return (
                  <button
                    key={th.id}
                    type="button"
                    onClick={() => setActiveThemeId(isActive ? null : th.id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all cursor-pointer ${isActive
                      ? "bg-[#0f172a] text-white border-[#0f172a]"
                      : "bg-white/85 text-[#334155] border-indigo-100 hover:bg-white"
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
          )}

          {/* Emerging Trends Streamgraph EChart */}
          {emergingSeries.buckets.length === 0 ? (
            <div className="py-12 text-center text-xs text-[#64748b] rounded-2xl border border-dashed border-indigo-200/70 bg-white/50">
              No timeline signal data in the selected window. Run a Sweep or widen the date range to visualize rising market themes.
            </div>
          ) : (
            <EChart
              option={emergingStreamOption}
              onChartClick={handleStreamClick}
              className="w-full h-[240px]"
              ariaLabel="Emerging Trends streamgraph"
            />
          )}

          {/* Compact Momentum Deep-Links to Full Trends */}
          {patterns.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-indigo-100/70">
              <div className="flex flex-wrap items-center gap-1.5">
                {patterns.slice(0, 3).map((pat) => {
                  const theme = getMomentumTheme(pat.momentumLabel);
                  const href = pat.cluster_id
                    ? `/app/trends?cluster_id=${encodeURIComponent(pat.cluster_id)}`
                    : "/app/trends";
                  return (
                    <Link
                      key={pat.id}
                      href={href}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/80 hover:bg-white border border-indigo-100 text-[11px] font-semibold text-[#334155] hover:text-[#5b4fe9] transition-colors max-w-[230px]"
                    >
                      <TrendingUp className="w-3 h-3 text-[#5b4fe9] shrink-0" />
                      <span className="truncate">{pat.title}</span>
                      <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full border ${theme.badgeBg} ${theme.badgeText} ${theme.badgeBorder} shrink-0`}>
                        {theme.label}
                      </span>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </motion.section>

      {/* Action Review Modal */}
      <AnimatePresence>
        {selectedAction && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/25 backdrop-blur-xs"
            onClick={() => setSelectedAction(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="app-card max-w-md w-full p-5 space-y-4 bg-white/95"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#5b4fe9]">
                    {selectedAction.department} · {selectedAction.priority}
                    {selectedAction.competitor ? ` · ${selectedAction.competitor}` : ""}
                  </span>
                  <h3 className="text-base font-extrabold text-[#0f172a] mt-1">
                    {selectedAction.title}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedAction(null)}
                  className="p-1 text-[#64748b] hover:text-[#0f172a] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {(selectedAction.description || selectedAction.why_it_matters) && (
                <div className="rounded-xl bg-indigo-50/50 border border-indigo-100 p-3 text-xs text-[#334155] leading-relaxed">
                  {selectedAction.description || selectedAction.why_it_matters}
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleTransitionAction("accepted")}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Accept</span>
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleTransitionAction("completed")}
                  className="flex-1 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  Complete
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => handleTransitionAction("dismissed")}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-[#64748b] cursor-pointer disabled:opacity-50"
                >
                  Dismiss
                </button>
              </div>

              <div className="pt-1 border-t border-indigo-100/70 flex justify-end">
                <Link
                  href={`/app/actions?action=${encodeURIComponent(selectedAction.id)}`}
                  className="text-xs font-semibold text-[#5b4fe9] hover:underline inline-flex items-center gap-1"
                >
                  <span>Open in Action Center</span>
                  <ArrowRight className="w-3 h-3" />
                </Link>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
        </>
      )}
    </div>
  );
}
