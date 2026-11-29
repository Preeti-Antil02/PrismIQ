"use client";

import * as React from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  Users,
  Calendar,
  ShieldAlert,
  Zap,
  ChevronRight,
  ChevronDown,
  Star,
  BarChart2,
  Target,
  Lightbulb,
  ArrowRight,
  MessageSquare,
  Database,
  Share2,
  TrendingUp,
  Sparkles,
  Upload,
  RefreshCw,
  Send,
  CheckCircle2,
  Loader2,
  X,
} from "lucide-react";
import { useWorkspace, useAppEvidence } from "./AppShell";
import { IntelligenceLoadingOrb } from "./IntelligenceLoadingOrb";
import { FloatingPipelineIndicator } from "./FloatingPipelineIndicator";
import {
  fetchOverview,
  fetchCrmWinLossSummary,
  fetchCustomerFeedback,
  fetchCustomerThemes,
  fetchIngestionJob,
  fetchCompetitorTriangulation,
  importCrmDealsCsv,
  submitFieldIntel,
  triggerPumbleSync,
  triggerReviewCollection,
  uploadReviewCsv,
  updateNextBestActionStatus,
  type OverviewPayload,
  type OverviewAttentionItem,
  type OverviewNextBestAction,
  type CrmWinLossSummary,
  type TriangulationPayload,
} from "@/lib/api";

const FIELD_CHANNELS = new Set(["pumble_field", "in_app_field", "interview", "support_ticket", "notes"]);
const REVIEW_CHANNELS = new Set(["g2", "capterra", "trustradius", "reddit", "customer_review", "survey"]);

function formatArrCompact(amount: number): string {
  if (!amount) return "$0";
  if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(1)}M`;
  if (amount >= 1_000) return `$${Math.round(amount / 1_000)}k`;
  return `$${Math.round(amount)}`;
}

function ImpactPill({ level }: { level: string }) {
  const norm = (level || "Medium").toLowerCase();
  if (norm === "high" || norm === "critical") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#ffe4e6] text-[#e11d48] border border-[#fecdd3] shrink-0">
        <span className="w-1.5 h-1.5 rounded-full bg-[#e11d48]" />
        High Impact
      </span>
    );
  }
  if (norm === "low") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600 border border-slate-200 shrink-0">
        <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
        Low Impact
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#fef3c7] text-[#d97706] border border-[#fde68a] shrink-0">
      <span className="w-1.5 h-1.5 rounded-full bg-[#d97706]" />
      Medium Impact
    </span>
  );
}

export function OverviewPage() {
  const { targetCompany, tenantId, pipeline, pipelineSyncVersion, pipelineJustCompleted } = useWorkspace();
  const { openEvidence } = useAppEvidence();

  const [overview, setOverview] = React.useState<OverviewPayload | null>(null);
  const [crmSummary, setCrmSummary] = React.useState<CrmWinLossSummary | null>(null);
  const [feedbackRecords, setFeedbackRecords] = React.useState<any[]>([]);
  const [feedbackThemes, setFeedbackThemes] = React.useState<any[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // Progressive disclosure states
  const [expandedSource, setExpandedSource] = React.useState<"internal" | "crm" | "reviews" | null>(null);
  const [patternIdx, setPatternIdx] = React.useState(0);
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

  // Triangulation drawer state
  const [triangulationData, setTriangulationData] = React.useState<TriangulationPayload | null>(null);
  const [triLoading, setTriLoading] = React.useState(false);
  const [patternPaused, setPatternPaused] = React.useState(false);
  const [expandedAspect, setExpandedAspect] = React.useState<string | null>(null);

  const crmFileRef = React.useRef<HTMLInputElement | null>(null);
  const reviewFileRef = React.useRef<HTMLInputElement | null>(null);

  const loadAll = React.useCallback(async () => {
    if (!tenantId) return;
    try {
      setError(null);
      const [ovRes, crmRes, fbRes, thRes] = await Promise.allSettled([
        fetchOverview(targetCompany, "6m", tenantId),
        fetchCrmWinLossSummary(tenantId),
        fetchCustomerFeedback(undefined, undefined, undefined, tenantId),
        fetchCustomerThemes(undefined, undefined, tenantId),
      ]);

      if (ovRes.status === "fulfilled") {
        setOverview(ovRes.value);
      } else {
        setError("Failed to load live workspace overview.");
      }
      if (crmRes.status === "fulfilled") setCrmSummary(crmRes.value);
      if (fbRes.status === "fulfilled") setFeedbackRecords(fbRes.value.feedback || []);
      if (thRes.status === "fulfilled") setFeedbackThemes(thRes.value.themes || []);
    } finally {
      setLoading(false);
    }
  }, [targetCompany, tenantId]);

  React.useEffect(() => {
    setLoading(true);
    loadAll();
  }, [loadAll, pipelineSyncVersion]);

  const patterns = overview?.emerging_strategic_patterns || [];
  React.useEffect(() => {
    if (patternIdx >= patterns.length) setPatternIdx(0);
  }, [patterns.length, patternIdx]);

  React.useEffect(() => {
    if (patterns.length <= 1 || patternPaused) return;
    const timer = setInterval(() => {
      setPatternIdx((prev) => (prev + 1) % patterns.length);
    }, 7000);
    return () => clearInterval(timer);
  }, [patterns.length, patternPaused]);

  const fieldRecords = React.useMemo(
    () => feedbackRecords.filter((r) => FIELD_CHANNELS.has(String(r.feedback_channel || "").toLowerCase())),
    [feedbackRecords]
  );
  const reviewRecords = React.useMemo(
    () => feedbackRecords.filter((r) => REVIEW_CHANNELS.has(String(r.feedback_channel || "").toLowerCase())),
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

  const handleOpenAttentionDetails = async (item: OverviewAttentionItem) => {
    openEvidence({
      id: item.id,
      title: item.title,
      company_name: item.competitor,
      source: item.department || "Competitive Intelligence",
      published_at: item.date,
      tier: item.impact_level === "High" ? "must_know" : item.impact_level === "Low" ? "nice_to_know" : "should_know",
      why_it_matters: item.description,
    });
    if (item.competitor) {
      setTriLoading(true);
      try {
        const tri = await fetchCompetitorTriangulation(item.competitor, tenantId);
        setTriangulationData(tri);
      } catch {
        setTriangulationData(null);
      } finally {
        setTriLoading(false);
      }
    }
  };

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
    } catch (err: any) {
      setSourceToast(err.message || "Failed to submit field intel.");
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
    } catch (err: any) {
      setSourceToast(err.message || "Pumble sync failed.");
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
    } catch (err: any) {
      setSourceToast(err.message || "CRM import failed.");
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
    } catch (err: any) {
      setSourceToast(err.message || "Review upload failed.");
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
    } catch (err: any) {
      setSourceToast(err.message || "Review collection failed.");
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

  if (loading && !overview) {
    return (
      <IntelligenceLoadingOrb
        mode="compact"
        targetCompany={targetCompany}
        label="Synchronizing Competitive Intelligence..."
        subtitle="Loading live signals, CRM attribution, field notes, and actions."
      />
    );
  }

  const displayCompany = overview?.target_company || targetCompany;
  const kpiCompetitors = overview?.metrics?.tracked_competitors?.value ?? 0;
  const kpiEvents = overview?.metrics?.verified_events?.value ?? 0;
  const kpiPriority = overview?.metrics?.high_priority_developments?.value ?? 0;
  const kpiActions = overview?.metrics?.pending_actions?.value ?? 0;

  const attentionItems = (overview?.what_deserves_attention || []).slice(0, 4);
  const nbaItems = (overview?.next_best_actions || []).slice(0, 3);
  const activePattern = patterns[patternIdx];

  const latestFieldQuote = fieldRecords[0]?.raw_quote
    ? `${fieldRecords[0].feedback_channel === "pumble_field" ? "Pumble" : "Field"}: ${fieldRecords[0].raw_quote}`
    : "No field notes captured yet";

  const topCrmComp = crmSummary?.competitors?.[0];
  const crmPreview = topCrmComp
    ? `${topCrmComp.competitor_name}: ${topCrmComp.win_rate ?? "—"}% win rate · ${formatArrCompact(topCrmComp.lost_arr)} lost`
    : "No CRM deals imported yet";

  const topReviewTheme = feedbackThemes[0];
  const reviewPreview = topReviewTheme
    ? `${topReviewTheme.company_name}: ${topReviewTheme.theme_title} (${topReviewTheme.occurrence_count}x)`
    : "No customer reviews analyzed yet";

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

      {/* Hero Section */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className="pt-1 space-y-2"
      >
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/80 border border-indigo-200/60 backdrop-blur-md shadow-2xs">
          <Sparkles className="w-3 h-3 text-[#5b4fe9]" />
          <span className="text-[10px] font-extrabold tracking-widest uppercase text-[#5b4fe9]">
            Competitive Intelligence
          </span>
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-[#0f172a]" suppressHydrationWarning>
          {displayCompany}
        </h1>
        <p className="text-sm text-[#64748b] max-w-2xl">
          Competitive landscape, emerging threats and strategic intelligence.
        </p>
      </motion.section>

      {/* 4-Segment Unified KPI Strip */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.04, ease: [0.16, 1, 0.3, 1] }}
        className="app-card overflow-hidden"
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-indigo-100/80">
          {[
            { label: "Competitors", value: kpiCompetitors, href: "/app/competitors", icon: Users, tint: "bg-indigo-50 text-[#5b4fe9]" },
            { label: "Events", value: kpiEvents, href: "/app/events", icon: Calendar, tint: "bg-sky-50 text-sky-600" },
            { label: "Priority", value: kpiPriority, href: "/app/signals", icon: ShieldAlert, tint: "bg-rose-50 text-rose-500" },
            { label: "Actions", value: kpiActions, href: "/app/actions", icon: Zap, tint: "bg-amber-50 text-amber-500" },
          ].map((kpi) => {
            const Icon = kpi.icon;
            return (
              <Link
                key={kpi.label}
                href={kpi.href}
                className="flex items-center justify-between px-5 py-4 hover:bg-white/60 transition-colors group"
              >
                <div className="flex items-center gap-3.5">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${kpi.tint}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="text-2xl font-extrabold tracking-tight text-[#0f172a] font-mono">
                      {kpi.value}
                    </div>
                    <div className="text-xs font-medium text-[#64748b]">{kpi.label}</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#94a3b8] group-hover:text-[#5b4fe9] group-hover:translate-x-0.5 transition-all" />
              </Link>
            );
          })}
        </div>
      </motion.section>

      {/* Row 1: What Deserves Attention + Next Best Actions */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
        className="grid grid-cols-1 lg:grid-cols-12 gap-5"
      >
        {/* Left: What Deserves Attention */}
        <div className="lg:col-span-7 app-card p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Star className="w-4 h-4 text-[#5b4fe9] fill-[#5b4fe9]" />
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
            <div className="py-8 text-center text-xs text-[#64748b]">
              No priority signals detected yet — run a Sweep to collect live intelligence.
            </div>
          ) : (
            <div className="divide-y divide-indigo-100/60">
              {attentionItems.map((item) => (
                <div
                  key={item.id}
                  className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3 group"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-indigo-50 border border-indigo-100 flex items-center justify-center text-xs font-extrabold text-[#5b4fe9] shrink-0">
                      {(item.competitor || "PR").slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-[#0f172a] truncate">{item.title}</div>
                      <div className="text-xs text-[#64748b] truncate">{item.description}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <ImpactPill level={item.impact_level} />
                    <button
                      type="button"
                      onClick={() => handleOpenAttentionDetails(item)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold bg-white/90 hover:bg-white border border-indigo-100 text-[#0f172a] shadow-2xs transition-all cursor-pointer"
                    >
                      <span>View Details</span>
                      <ArrowRight className="w-3 h-3 text-[#64748b]" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Next Best Actions */}
        <div className="lg:col-span-5 app-card p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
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
            <div className="py-8 text-center text-xs text-[#64748b]">
              No pending actions yet. Actions are synthesized as signals and CRM deals arrive.
            </div>
          ) : (
            <div className="divide-y divide-indigo-100/60">
              {nbaItems.map((act, idx) => {
                const Icon = idx === 0 ? BarChart2 : idx === 1 ? Target : Lightbulb;
                const tint =
                  idx === 0
                    ? "bg-indigo-50 text-[#5b4fe9]"
                    : idx === 1
                    ? "bg-rose-50 text-rose-500"
                    : "bg-sky-50 text-sky-600";
                const ctaLabel = idx === 0 ? "Take Action" : idx === 1 ? "Explore" : "View Insights";
                return (
                  <div key={act.id} className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${tint}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-bold text-[#0f172a] truncate">{act.title}</div>
                        <div className="text-xs text-[#64748b] truncate">
                          {act.department} · {act.priority}
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedAction(act)}
                      className="px-3.5 py-1.5 rounded-full text-xs font-semibold bg-indigo-50/90 hover:bg-indigo-100 text-[#5b4fe9] border border-indigo-200/60 transition-colors shrink-0 cursor-pointer"
                    >
                      {ctaLabel}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </motion.section>

      {/* Row 2: Intelligence Sources (Expandable Accordions) + Emerging Strategic Patterns */}
      <motion.section
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, delay: 0.12, ease: [0.16, 1, 0.3, 1] }}
        className="grid grid-cols-1 lg:grid-cols-12 gap-5"
      >
        {/* Left: Intelligence Sources */}
        <div className="lg:col-span-7 app-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-50 flex items-center justify-center text-[#5b4fe9]">
                <Share2 className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-base font-bold text-[#0f172a]">Intelligence Sources</h2>
                <p className="text-xs text-[#64748b]">Unified intelligence from across your organization</p>
              </div>
            </div>
            {sourceToast && (
              <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-indigo-50 text-[#5b4fe9] border border-indigo-200/60">
                {sourceToast}
              </span>
            )}
          </div>

          <div className="space-y-2.5">
            {/* 1. Internal Team Intelligence */}
            <div className="rounded-2xl border border-indigo-100/80 bg-white/70 overflow-hidden">
              <button
                type="button"
                onClick={() => setExpandedSource(expandedSource === "internal" ? null : "internal")}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/80 transition-colors text-left cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-indigo-50 text-[#5b4fe9] flex items-center justify-center shrink-0">
                    <MessageSquare className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[#0f172a]">Internal Team Intelligence</div>
                    <div className="flex items-center gap-1.5 text-xs text-[#64748b]">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <span>
                        {fieldRecords.length > 0
                          ? `Connected · ${fieldRecords.length} insight${fieldRecords.length === 1 ? "" : "s"}`
                          : "Ready · Log field or Pumble intel"}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 min-w-0 max-w-[50%]">
                  <span className="hidden sm:inline-block truncate px-3 py-1 rounded-full bg-slate-100/90 text-[11px] font-medium text-[#475569]">
                    {latestFieldQuote}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-[#64748b] shrink-0 transition-transform ${
                      expandedSource === "internal" ? "rotate-180" : ""
                    }`}
                  />
                </div>
              </button>

              <AnimatePresence initial={false}>
              {expandedSource === "internal" && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="overflow-hidden"
                >
                <div className="px-4 pb-4 pt-2 border-t border-indigo-100/60 space-y-3 bg-white/50">
                  <form onSubmit={handleSubmitFieldIntel} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={intelCompetitor}
                      onChange={(e) => setIntelCompetitor(e.target.value)}
                      placeholder="Competitor (optional)"
                      className="sm:col-span-3 px-3 py-2 rounded-xl border border-indigo-100 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#5b4fe9]"
                    />
                    <input
                      type="text"
                      value={intelText}
                      onChange={(e) => setIntelText(e.target.value)}
                      placeholder="Log rep objection, pricing feedback, or Pumble insight..."
                      className="sm:col-span-6 px-3 py-2 rounded-xl border border-indigo-100 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#5b4fe9]"
                    />
                    <div className="sm:col-span-3 flex items-center gap-1.5">
                      <button
                        type="submit"
                        disabled={intelSubmitting}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                      >
                        {intelSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                        <span>Log</span>
                      </button>
                      <button
                        type="button"
                        onClick={handlePumbleSync}
                        disabled={pumbleSyncing}
                        title="Sync opted-in Pumble channel"
                        className="px-2.5 py-2 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-[#5b4fe9] text-xs font-bold disabled:opacity-50 cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${pumbleSyncing ? "animate-spin" : ""}`} />
                      </button>
                    </div>
                  </form>
                  {fieldRecords.slice(0, 3).map((rec) => (
                    <div key={rec.id} className="text-xs text-[#475569] flex items-center justify-between gap-2 bg-white/80 px-3 py-2 rounded-xl border border-indigo-50">
                      <span className="truncate">
                        <strong className="text-[#0f172a]">{rec.company_name}:</strong> {rec.raw_quote}
                      </span>
                      <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-indigo-50 text-[#5b4fe9] shrink-0">
                        {rec.aspect || rec.category}
                      </span>
                    </div>
                  ))}
                </div>
                </motion.div>
              )}
              </AnimatePresence>
            </div>

            {/* 2. CRM Intelligence */}
            <div className="rounded-2xl border border-indigo-100/80 bg-white/70 overflow-hidden">
              <button
                type="button"
                onClick={() => setExpandedSource(expandedSource === "crm" ? null : "crm")}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/80 transition-colors text-left cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                    <Database className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[#0f172a]">CRM Intelligence</div>
                    <div className="text-xs text-[#64748b]">
                      {crmSummary && crmSummary.total_deals > 0
                        ? `${crmSummary.total_deals} deals · ${crmSummary.overall_win_rate ?? "—"}% win rate`
                        : "Import CSV"}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 min-w-0 max-w-[50%]">
                  <span className="hidden sm:inline-block truncate px-3 py-1 rounded-full bg-slate-100/90 text-[11px] font-medium text-[#475569]">
                    {crmPreview}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-[#64748b] shrink-0 transition-transform ${
                      expandedSource === "crm" ? "rotate-180" : ""
                    }`}
                  />
                </div>
              </button>

              <AnimatePresence initial={false}>
              {expandedSource === "crm" && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="overflow-hidden"
                >
                <div className="px-4 pb-4 pt-2 border-t border-indigo-100/60 space-y-3 bg-white/50">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs text-[#64748b]">
                      Upload CRM CSV (`deal_id, competitor, outcome, amount, segment, loss_reason, notes`)
                    </span>
                    <input ref={crmFileRef} type="file" accept=".csv,.tsv" onChange={handleCrmUpload} className="hidden" />
                    <button
                      type="button"
                      onClick={() => crmFileRef.current?.click()}
                      disabled={crmUploading}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold disabled:opacity-50 cursor-pointer shrink-0"
                    >
                      {crmUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      <span>Import CRM CSV</span>
                    </button>
                  </div>
                  {(crmSummary?.competitors || []).slice(0, 3).map((c) => (
                    <div key={c.competitor_name} className="text-xs flex items-center justify-between bg-white/80 px-3 py-2 rounded-xl border border-indigo-50">
                      <span className="font-bold text-[#0f172a]">{c.competitor_name}</span>
                      <span className="font-mono text-[#475569]">
                        {c.win_rate ?? "—"}% win · {c.lost_deals} lost ({formatArrCompact(c.lost_arr)} ARR)
                      </span>
                    </div>
                  ))}
                </div>
                </motion.div>
              )}
              </AnimatePresence>
            </div>

            {/* 3. Customer Review Intelligence */}
            <div className="rounded-2xl border border-indigo-100/80 bg-white/70 overflow-hidden">
              <button
                type="button"
                onClick={() => setExpandedSource(expandedSource === "reviews" ? null : "reviews")}
                className="w-full px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/80 transition-colors text-left cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                    <Star className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-[#0f172a]">Customer Review Intelligence</div>
                    <div className="text-xs text-[#64748b]">
                      {reviewRecords.length > 0 ? `Analyze Reviews · ${reviewRecords.length} records` : "Analyze Reviews"}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 min-w-0 max-w-[50%]">
                  <span className="hidden sm:inline-block truncate px-3 py-1 rounded-full bg-slate-100/90 text-[11px] font-medium text-[#475569]">
                    {reviewPreview}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-[#64748b] shrink-0 transition-transform ${
                      expandedSource === "reviews" ? "rotate-180" : ""
                    }`}
                  />
                </div>
              </button>

              <AnimatePresence initial={false}>
              {expandedSource === "reviews" && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  className="overflow-hidden"
                >
                <div className="px-4 pb-4 pt-2 border-t border-indigo-100/60 space-y-3 bg-white/50">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={reviewCompanyInput}
                      onChange={(e) => setReviewCompanyInput(e.target.value)}
                      placeholder="Competitor filter (optional)"
                      className="flex-1 min-w-[160px] px-3 py-1.5 rounded-xl border border-indigo-100 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#5b4fe9]"
                    />
                    <button
                      type="button"
                      onClick={handleCollectReviews}
                      disabled={reviewCollecting}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      {reviewCollecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                      <span>Collect Reddit & Web</span>
                    </button>
                    <input ref={reviewFileRef} type="file" accept=".csv,.tsv" onChange={handleReviewUpload} className="hidden" />
                    <button
                      type="button"
                      onClick={() => reviewFileRef.current?.click()}
                      disabled={reviewUploading}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-[#5b4fe9] text-xs font-bold disabled:opacity-50 cursor-pointer"
                    >
                      {reviewUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                      <span>Upload Review CSV</span>
                    </button>
                  </div>
                  {feedbackThemes.slice(0, 3).map((th) => (
                    <div key={th.id} className="text-xs flex items-center justify-between bg-white/80 px-3 py-2 rounded-xl border border-indigo-50">
                      <span className="truncate font-semibold text-[#0f172a]">
                        {th.company_name} — {th.theme_title}
                      </span>
                      <span className="font-mono text-[11px] text-[#5b4fe9] shrink-0">{th.occurrence_count}x</span>
                    </div>
                  ))}
                </div>
                </motion.div>
              )}
              </AnimatePresence>
            </div>
          </div>
        </div>

        {/* Right: Emerging Strategic Patterns */}
        <div
          onMouseEnter={() => setPatternPaused(true)}
          onMouseLeave={() => setPatternPaused(false)}
          className="lg:col-span-5 app-card p-5 flex flex-col justify-between relative overflow-hidden"
        >
          <div className="flex items-center justify-between relative z-10">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[#5b4fe9]" />
              <h2 className="text-base font-bold text-[#0f172a]">Emerging Strategic Patterns</h2>
            </div>
            <Link
              href="/app/trends"
              className="text-xs font-semibold text-[#5b4fe9] hover:text-[#4f46e5] inline-flex items-center gap-1"
            >
              <span>View in Trends</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {/* Subtle Lavender Wave SVG Backdrop */}
          <svg
            viewBox="0 0 400 120"
            className="w-full h-24 my-2 opacity-60 pointer-events-none"
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id="patternWaveGrad" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#818cf8" stopOpacity="0.25" />
                <stop offset="50%" stopColor="#6366f1" stopOpacity="0.45" />
                <stop offset="100%" stopColor="#c084fc" stopOpacity="0.25" />
              </linearGradient>
            </defs>
            <path d="M0,85 C80,35 160,105 240,55 C310,15 360,65 400,45 L400,120 L0,120 Z" fill="url(#patternWaveGrad)" />
            <path d="M0,95 C100,55 180,115 270,70 C340,35 375,80 400,65 L400,120 L0,120 Z" fill="url(#patternWaveGrad)" opacity="0.5" />
          </svg>

          {activePattern ? (
            <div className="relative z-10 space-y-2.5">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activePattern.id || patternIdx}
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -12 }}
                  transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                  className="space-y-2"
                >
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-indigo-50 text-[#5b4fe9] border border-indigo-200/60">
                    <Sparkles className="w-3 h-3" />
                    {activePattern.tag || "Rising Trend"}
                  </span>
                  <div className="text-base font-extrabold text-[#0f172a] leading-snug">
                    {activePattern.title}
                  </div>
                  <div className="text-xs text-[#64748b]">
                    Found in {activePattern.related_events_count || 1}+ sources across{" "}
                    {activePattern.competitors_count || activePattern.companies?.length || 1} competitor(s).
                  </div>
                </motion.div>
              </AnimatePresence>
              {patterns.length > 1 && (
                <div className="flex items-center justify-center gap-1.5 pt-2">
                  {patterns.slice(0, 5).map((p, idx) => (
                    <button
                      key={p.id || idx}
                      type="button"
                      onClick={() => setPatternIdx(idx)}
                      aria-label={`Pattern ${idx + 1}`}
                      className={`h-1.5 rounded-full transition-all cursor-pointer ${
                        idx === patternIdx ? "w-4 bg-[#5b4fe9]" : "w-1.5 bg-indigo-200 hover:bg-indigo-300"
                      }`}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="relative z-10 py-4 text-xs text-[#64748b]">
              No cross-competitor strategic patterns detected yet.
            </div>
          )}
        </div>
      </motion.section>

      {/* Slide-Over Cross-Source Triangulation Drawer */}
      <AnimatePresence>
        {(triLoading || triangulationData) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex justify-end bg-slate-900/20 backdrop-blur-xs"
            onClick={() => { setTriangulationData(null); setExpandedAspect(null); }}
          >
            <motion.aside
              initial={{ x: 32, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 32, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md h-full bg-white/90 backdrop-blur-2xl border-l border-white/80 shadow-2xl p-6 overflow-y-auto space-y-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-[#5b4fe9]">
                    Cross-Source Triangulation
                  </span>
                  <h3 className="text-xl font-extrabold text-[#0f172a] mt-0.5">
                    {triangulationData?.competitor_name || "Loading..."}
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => { setTriangulationData(null); setExpandedAspect(null); }}
                  className="p-1.5 rounded-lg text-[#64748b] hover:text-[#0f172a] hover:bg-indigo-50 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {triLoading ? (
                <div className="py-12 text-center text-xs text-[#64748b]">Loading triangulated intelligence...</div>
              ) : triangulationData ? (
                <>
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="p-3 rounded-2xl bg-indigo-50/70 border border-indigo-100">
                      <div className="text-[10px] font-bold uppercase text-[#64748b]">ARR at Risk</div>
                      <div className="text-lg font-extrabold text-[#0f172a] font-mono">
                        {formatArrCompact(triangulationData.revenue_at_risk)}
                      </div>
                    </div>
                    <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-100">
                      <div className="text-[10px] font-bold uppercase text-[#64748b]">Win Rate</div>
                      <div className="text-lg font-extrabold text-[#0f172a] font-mono">
                        {triangulationData.crm_metrics?.win_rate ?? "—"}%
                      </div>
                    </div>
                    <div className="p-3 rounded-2xl bg-rose-50/70 border border-rose-100">
                      <div className="text-[10px] font-bold uppercase text-[#64748b]">High Conviction</div>
                      <div className="text-lg font-extrabold text-[#0f172a] font-mono">
                        {triangulationData.high_conviction_count}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div className="text-xs font-bold uppercase tracking-wider text-[#64748b]">
                      Converging Aspects
                    </div>
                    {(triangulationData.triangulated_signals || []).length === 0 ? (
                      <div className="text-xs text-[#64748b] py-4">No triangulated signals recorded yet.</div>
                    ) : (
                      triangulationData.triangulated_signals.map((sig) => {
                        const isOpen = expandedAspect === sig.aspect;
                        return (
                          <div key={sig.aspect} className="rounded-2xl border border-indigo-100 bg-white/80 overflow-hidden">
                            <button
                              type="button"
                              onClick={() => setExpandedAspect(isOpen ? null : sig.aspect)}
                              className="w-full px-3.5 py-3 flex items-center justify-between gap-2 text-left hover:bg-indigo-50/40 cursor-pointer"
                            >
                              <div>
                                <div className="text-xs font-bold text-[#0f172a]">{sig.aspect}</div>
                                <div className="text-[11px] text-[#64748b]">
                                  {sig.sources_present.join(" · ")}
                                </div>
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                                  sig.conviction === "High"
                                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                    : sig.conviction === "Medium"
                                    ? "bg-amber-50 text-amber-700 border border-amber-200"
                                    : "bg-slate-100 text-slate-600"
                                }`}
                              >
                                {sig.conviction}
                              </span>
                            </button>
                            <AnimatePresence initial={false}>
                              {isOpen && (
                                <motion.div
                                  initial={{ height: 0, opacity: 0 }}
                                  animate={{ height: "auto", opacity: 1 }}
                                  exit={{ height: 0, opacity: 0 }}
                                  transition={{ duration: 0.2 }}
                                  className="overflow-hidden border-t border-indigo-50"
                                >
                                  <div className="p-3.5 space-y-2 bg-indigo-50/20">
                                    <div className="text-xs text-[#475569]">{sig.summary}</div>
                                    {(sig.sample_quotes || []).map((q, qi) => (
                                      <div key={qi} className="text-[11px] text-[#0f172a] bg-white px-2.5 py-2 rounded-xl border border-indigo-50">
                                        <span className="font-bold uppercase text-[#5b4fe9] mr-1.5">[{q.source}]</span>
                                        {q.text}
                                      </div>
                                    ))}
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              ) : null}
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Compact Action Review Modal */}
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
                  </span>
                  <h3 className="text-base font-extrabold text-[#0f172a] mt-1">{selectedAction.title}</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedAction(null)}
                  className="p-1 text-[#64748b] hover:text-[#0f172a] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex items-center gap-2 pt-2">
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
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
