"use client";

import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Share2,
  Globe,
  FileText,
  Database,
  ShieldCheck,
  MessageSquare,
  Star,
  Plus,
  RefreshCw,
  Upload,
  Send,
  Loader2,
  AlertCircle,
  X,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import type {
  CrmWinLossSummary,
  CustomerFeedbackRecord,
  CustomerFeedbackTheme,
  OverviewIntelligenceCoverage,
} from "@/lib/api";
import {
  type IntelligenceSourceTab,
  buildSourceCounts,
  formatArrCompact,
  formatChannelLabel,
  pickDefaultSourceTab,
} from "@/lib/intelligence-sources";
import { formatRelativeTime } from "@/lib/timeUtils";

export interface SourceFetchErrors {
  crm?: string | null;
  feedback?: string | null;
  themes?: string | null;
}

export interface IntelligenceSourcesCardProps {
  tenantId?: string;
  coverage?: OverviewIntelligenceCoverage | null;
  fieldRecords: CustomerFeedbackRecord[];
  reviewRecords: CustomerFeedbackRecord[];
  feedbackThemes: CustomerFeedbackTheme[];
  crmSummary: CrmWinLossSummary | null;
  sourceErrors?: SourceFetchErrors;
  sourceToast: string | null;
  // Field intel actions
  intelText: string;
  onIntelTextChange: (val: string) => void;
  intelCompetitor: string;
  onIntelCompetitorChange: (val: string) => void;
  intelSubmitting: boolean;
  onSubmitFieldIntel: (e: React.FormEvent) => void;
  pumbleSyncing: boolean;
  onPumbleSync: () => void;
  // CRM actions
  crmUploading: boolean;
  onCrmUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  // Review actions
  reviewCompanyInput: string;
  onReviewCompanyInputChange: (val: string) => void;
  reviewCollecting: boolean;
  onCollectReviews: () => void;
  reviewUploading: boolean;
  onReviewUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
}

type CoverageDetailPanel = "external" | "internal" | "crm_reviews" | "quality" | null;

function sentimentBadgeClass(sentiment?: string): string {
  const s = (sentiment || "").toLowerCase();
  if (s === "positive") return "bg-emerald-50 text-emerald-700 border-emerald-200/70";
  if (s === "negative") return "bg-rose-50 text-rose-700 border-rose-200/70";
  return "bg-slate-100 text-slate-600 border-slate-200/70";
}

function getLatestIsoTimestamp(items: Array<{ created_at?: string; updated_at?: string }>): string | null {
  let best: string | null = null;
  let bestMs = 0;
  for (const item of items) {
    const raw = item.updated_at || item.created_at;
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      best = raw;
    }
  }
  return best;
}

export function IntelligenceSourcesCard({
  tenantId,
  coverage,
  fieldRecords,
  reviewRecords,
  feedbackThemes,
  crmSummary,
  sourceErrors,
  sourceToast,
  intelText,
  onIntelTextChange,
  intelCompetitor,
  onIntelCompetitorChange,
  intelSubmitting,
  onSubmitFieldIntel,
  pumbleSyncing,
  onPumbleSync,
  crmUploading,
  onCrmUpload,
  reviewCompanyInput,
  onReviewCompanyInputChange,
  reviewCollecting,
  onCollectReviews,
  reviewUploading,
  onReviewUpload,
}: IntelligenceSourcesCardProps) {
  const counts = React.useMemo(
    () =>
      buildSourceCounts({
        fieldRecords,
        crmSummary,
        reviewRecords,
        feedbackThemes,
      }),
    [fieldRecords, crmSummary, reviewRecords, feedbackThemes]
  );

  const [expandedPanel, setExpandedPanel] = React.useState<{
    tenantId?: string;
    panel: CoverageDetailPanel;
  } | null>(null);

  const [manualTab, setManualTab] = React.useState<{
    tenantId?: string;
    tab: IntelligenceSourceTab;
  } | null>(null);
  const [showLogForm, setShowLogForm] = React.useState(false);

  const crmFileRef = React.useRef<HTMLInputElement | null>(null);
  const reviewFileRef = React.useRef<HTMLInputElement | null>(null);

  const activePanel: CoverageDetailPanel =
    expandedPanel && expandedPanel.tenantId === tenantId ? expandedPanel.panel : null;

  const activeTab: IntelligenceSourceTab =
    manualTab && manualTab.tenantId === tenantId
      ? manualTab.tab
      : pickDefaultSourceTab(counts);

  const togglePanel = (panel: CoverageDetailPanel, defaultSubTab?: IntelligenceSourceTab) => {
    setExpandedPanel((prev) =>
      prev && prev.tenantId === tenantId && prev.panel === panel
        ? { tenantId, panel: null }
        : { tenantId, panel }
    );
    if (defaultSubTab) {
      setManualTab({ tenantId, tab: defaultSubTab });
    }
  };

  // Merge backend coverage metadata with live client-fetched counts/timestamps
  const externalCount = coverage?.external?.sources_count ?? 0;
  const externalSignalsCount = coverage?.external?.signals_count ?? 0;
  const externalChannels = coverage?.external?.channels ?? [];
  const externalFreshness = coverage?.external?.last_updated
    ? `Last: ${formatRelativeTime(coverage.external.last_updated).relative}`
    : "No sync yet";

  const internalCount = Math.max(
    counts.fieldCount,
    coverage?.internal?.insights_count ?? 0
  );
  const latestFieldIso = getLatestIsoTimestamp(fieldRecords) || coverage?.internal?.last_updated || null;
  const internalFreshness = latestFieldIso
    ? `Last: ${formatRelativeTime(latestFieldIso).relative}`
    : "No notes yet";

  const crmAndReviewsCount =
    (counts.crmDealsCount + Math.max(counts.reviewCount, counts.themeCount)) ||
    (coverage?.crm_and_reviews?.total_count ?? 0);
  const latestReviewOrCrmIso =
    getLatestIsoTimestamp(reviewRecords) || coverage?.crm_and_reviews?.last_updated || null;
  const crmReviewsFreshness = latestReviewOrCrmIso
    ? `Last: ${formatRelativeTime(latestReviewOrCrmIso).relative}`
    : crmAndReviewsCount > 0
      ? `${counts.crmDealsCount} CRM · ${counts.reviewDisplayCount} rev`
      : "Not connected";

  const coverageScore = coverage?.coverage_quality?.score ?? 0;
  const coverageDeltaLabel = coverage?.coverage_quality?.delta_label || "No coverage yet";

  const statusKey = coverage?.status || "awaiting_sync";
  const statusLabel = coverage?.status_label || "Awaiting First Sync";
  const statusPillStyle =
    statusKey === "active"
      ? "bg-emerald-50 text-emerald-700 border-emerald-200/80"
      : statusKey === "syncing"
        ? "bg-indigo-50 text-[#5b4fe9] border-indigo-200/80"
        : statusKey === "partial"
          ? "bg-amber-50 text-amber-700 border-amber-200/80"
          : "bg-slate-100 text-slate-600 border-slate-200/80";

  // SVG circular gauge geometry
  const ringRadius = 17;
  const ringCirc = 2 * Math.PI * ringRadius;
  const ringOffset = ringCirc - (Math.max(0, Math.min(100, coverageScore)) / 100) * ringCirc;

  const activeError =
    activeTab === "internal"
      ? sourceErrors?.feedback
      : activeTab === "crm"
        ? sourceErrors?.crm
        : sourceErrors?.themes || sourceErrors?.feedback;

  return (
    <div className="lg:col-span-5 app-card p-5 flex flex-col justify-between gap-4">
      {/* Header matching Reference Image */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100/80 flex items-center justify-center text-[#5b4fe9] shrink-0 mt-0.5">
            <Share2 className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-base font-bold text-[#0f172a]">Intelligence Sources</h2>
            <p className="text-xs text-[#64748b]">
              Verified external streams, internal intel, and coverage freshness.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${statusPillStyle}`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                statusKey === "active"
                  ? "bg-emerald-500"
                  : statusKey === "syncing"
                    ? "bg-[#5b4fe9] animate-pulse"
                    : statusKey === "partial"
                      ? "bg-amber-500"
                      : "bg-slate-400"
              }`}
            />
            {statusLabel}
          </span>
        </div>
      </div>

      {sourceToast && (
        <div className="text-[11px] font-semibold px-3 py-1.5 rounded-xl bg-indigo-50 text-[#5b4fe9] border border-indigo-200/60">
          {sourceToast}
        </div>
      )}

      {/* 4 Coverage Tiles matching Reference Image */}
      <div className="grid grid-cols-2 gap-2.5">
        {/* 1. External Sources */}
        <button
          type="button"
          onClick={() => togglePanel("external")}
          className={`text-left rounded-2xl p-3 border transition-all cursor-pointer flex flex-col items-center justify-between gap-2 ${
            activePanel === "external"
              ? "bg-white border-[#5b4fe9]/50 shadow-xs"
              : "bg-indigo-50/40 hover:bg-white/80 border-indigo-100/80"
          }`}
        >
          <div className="w-9 h-9 rounded-full bg-white border border-indigo-100/80 shadow-2xs flex items-center justify-center text-[#5b4fe9]">
            <Globe className="w-4 h-4" />
          </div>
          <div className="text-center space-y-0.5 min-w-0 w-full">
            <div className="text-xs font-bold text-[#0f172a] truncate">External Sources</div>
            <div className="text-[11px] font-semibold text-[#475569]">
              ({externalCount} {externalCount === 1 ? "source" : "sources"})
            </div>
            <div className="text-[10px] font-medium text-[#64748b] truncate">
              {externalFreshness}
            </div>
          </div>
        </button>

        {/* 2. Internal Intelligence */}
        <button
          type="button"
          onClick={() => togglePanel("internal", "internal")}
          className={`text-left rounded-2xl p-3 border transition-all cursor-pointer flex flex-col items-center justify-between gap-2 ${
            activePanel === "internal"
              ? "bg-white border-[#5b4fe9]/50 shadow-xs"
              : "bg-indigo-50/40 hover:bg-white/80 border-indigo-100/80"
          }`}
        >
          <div className="w-9 h-9 rounded-full bg-white border border-indigo-100/80 shadow-2xs flex items-center justify-center text-[#5b4fe9]">
            <FileText className="w-4 h-4" />
          </div>
          <div className="text-center space-y-0.5 min-w-0 w-full">
            <div className="text-xs font-bold text-[#0f172a] truncate">Internal Intel</div>
            <div className="text-[11px] font-semibold text-[#475569]">
              ({internalCount} {internalCount === 1 ? "insight" : "insights"})
            </div>
            <div className="text-[10px] font-medium text-[#64748b] truncate">
              {internalFreshness}
            </div>
          </div>
        </button>

        {/* 3. CRM & Customer Reviews */}
        <button
          type="button"
          onClick={() => togglePanel("crm_reviews", counts.crmDealsCount > 0 && counts.reviewDisplayCount === 0 ? "crm" : "reviews")}
          className={`text-left rounded-2xl p-3 border transition-all cursor-pointer flex flex-col items-center justify-between gap-2 ${
            activePanel === "crm_reviews"
              ? "bg-white border-[#5b4fe9]/50 shadow-xs"
              : "bg-indigo-50/40 hover:bg-white/80 border-indigo-100/80"
          }`}
        >
          <div className="w-9 h-9 rounded-full bg-white border border-indigo-100/80 shadow-2xs flex items-center justify-center text-[#5b4fe9]">
            <Database className="w-4 h-4" />
          </div>
          <div className="text-center space-y-0.5 min-w-0 w-full">
            <div className="text-xs font-bold text-[#0f172a] truncate">Reviews &amp; CRM</div>
            <div className="text-[11px] font-semibold text-[#475569]">
              ({crmAndReviewsCount} {crmAndReviewsCount === 1 ? "record" : "records"})
            </div>
            <div className="text-[10px] font-medium text-[#64748b] truncate">
              {crmReviewsFreshness}
            </div>
          </div>
        </button>

        {/* 4. Coverage Quality Ring */}
        <button
          type="button"
          onClick={() => togglePanel("quality")}
          className={`text-left rounded-2xl p-3 border transition-all cursor-pointer flex flex-col items-center justify-between gap-1.5 ${
            activePanel === "quality"
              ? "bg-white border-[#5b4fe9]/50 shadow-xs"
              : "bg-indigo-50/40 hover:bg-white/80 border-indigo-100/80"
          }`}
        >
          <div className="w-9 h-9 rounded-full bg-white border border-indigo-100/80 shadow-2xs flex items-center justify-center text-[#5b4fe9]">
            <ShieldCheck className="w-4 h-4" />
          </div>
          <div className="text-center space-y-1 min-w-0 w-full">
            <div className="text-xs font-bold text-[#0f172a] truncate">Coverage Quality</div>
            <div className="flex items-center justify-center gap-2">
              <div className="relative w-10 h-10 shrink-0">
                <svg viewBox="0 0 42 42" className="w-10 h-10 -rotate-90">
                  <circle
                    cx="21"
                    cy="21"
                    r={ringRadius}
                    fill="none"
                    stroke="#e2e8f0"
                    strokeWidth="4"
                  />
                  <circle
                    cx="21"
                    cy="21"
                    r={ringRadius}
                    fill="none"
                    stroke={coverageScore >= 70 ? "#10b981" : coverageScore >= 40 ? "#5b4fe9" : "#94a3b8"}
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeDasharray={ringCirc}
                    strokeDashoffset={ringOffset}
                  />
                </svg>
                <span className="absolute inset-0 flex items-center justify-center text-[10px] font-extrabold font-mono text-[#0f172a]">
                  {coverageScore}%
                </span>
              </div>
              <div className="text-left min-w-0">
                <div className="text-[10px] font-semibold text-[#059669] truncate">
                  {coverageDeltaLabel}
                </div>
              </div>
            </div>
          </div>
        </button>
      </div>

      {/* Quick Action Footer / Drawer Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => togglePanel("internal", "internal")}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/80 hover:bg-white border border-indigo-100 text-[#475569] hover:text-[#5b4fe9] font-semibold transition-colors cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>Log Field Intel</span>
          </button>
          <button
            type="button"
            onClick={() => togglePanel("crm_reviews", "reviews")}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/80 hover:bg-white border border-indigo-100 text-[#475569] hover:text-[#5b4fe9] font-semibold transition-colors cursor-pointer"
          >
            <Star className="w-3 h-3" />
            <span>Reviews &amp; CRM</span>
          </button>
        </div>

        <button
          type="button"
          onClick={() => togglePanel(activePanel ? null : "external")}
          className="inline-flex items-center gap-1 text-[#5b4fe9] font-semibold hover:underline cursor-pointer"
        >
          <span>{activePanel ? "Hide Details" : "Manage Sources"}</span>
          {activePanel ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Expandable Interactive Source Panel */}
      <AnimatePresence initial={false}>
        {activePanel && (
          <motion.div
            key="sources-drawer"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden"
          >
            <div className="pt-2 border-t border-indigo-100/70 space-y-3">
              {activePanel === "external" && (
                <div className="rounded-2xl bg-white/80 border border-indigo-100/80 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-[#0f172a]">
                      Active External Channels ({externalCount})
                    </span>
                    <span className="text-[11px] font-mono text-[#64748b]">
                      {externalSignalsCount} signals indexed
                    </span>
                  </div>
                  {externalChannels.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {externalChannels.map((ch) => (
                        <span
                          key={ch}
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-indigo-50/80 text-[#5b4fe9] border border-indigo-100"
                        >
                          {ch}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[#64748b]">
                      No external signal channels collected yet. Run a Sweep to ingest live news, GitHub, pricing, hiring, and research feeds.
                    </p>
                  )}
                </div>
              )}

              {activePanel === "quality" && (
                <div className="rounded-2xl bg-white/80 border border-indigo-100/80 p-3.5 grid grid-cols-3 gap-2 text-center">
                  <div className="p-2 rounded-xl bg-indigo-50/40">
                    <div className="text-sm font-extrabold font-mono text-[#0f172a]">
                      {coverage?.coverage_quality?.covered_competitors ?? 0}/
                      {coverage?.coverage_quality?.total_competitors ?? 0}
                    </div>
                    <div className="text-[10px] font-semibold text-[#64748b]">Rivals Covered</div>
                  </div>
                  <div className="p-2 rounded-xl bg-indigo-50/40">
                    <div className="text-sm font-extrabold font-mono text-[#0f172a]">
                      {coverage?.coverage_quality?.corroborated_events ?? 0}
                    </div>
                    <div className="text-[10px] font-semibold text-[#64748b]">Corroborated</div>
                  </div>
                  <div className="p-2 rounded-xl bg-indigo-50/40">
                    <div className="text-sm font-extrabold font-mono text-[#0f172a]">
                      {coverage?.coverage_quality?.active_streams ?? 0}
                    </div>
                    <div className="text-[10px] font-semibold text-[#64748b]">Active Streams</div>
                  </div>
                </div>
              )}

              {(activePanel === "internal" || activePanel === "crm_reviews") && (
                <div className="space-y-3">
                  {/* 3-Tab Segmented Switcher */}
                  <div
                    role="tablist"
                    aria-label="Intelligence Sources"
                    className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-slate-100/80 border border-indigo-100/70"
                  >
                    {[
                      {
                        id: "reviews" as const,
                        label: "Reviews",
                        count: Math.max(counts.themeCount, counts.reviewCount),
                        icon: Star,
                      },
                      {
                        id: "internal" as const,
                        label: "Internal Intel",
                        count: counts.fieldCount,
                        icon: MessageSquare,
                      },
                      {
                        id: "crm" as const,
                        label: "CRM",
                        count: counts.crmDealsCount,
                        icon: Database,
                      },
                    ].map((tab) => {
                      const Icon = tab.icon;
                      const isActive = activeTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => setManualTab({ tenantId, tab: tab.id })}
                          className={`flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                            isActive
                              ? "bg-white text-[#0f172a] shadow-2xs border border-indigo-100/80"
                              : "text-[#64748b] hover:text-[#0f172a] hover:bg-white/50"
                          }`}
                        >
                          <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? "text-[#5b4fe9]" : "text-[#64748b]"}`} />
                          <span className="truncate">{tab.label}</span>
                          <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-indigo-50 text-[#5b4fe9]">
                            {tab.count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {activeError && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-rose-50/90 border border-rose-200/70 text-xs text-rose-700">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{activeError}</span>
                    </div>
                  )}

                  {activeTab === "internal" && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#64748b]">
                          {fieldRecords.length > 0
                            ? `${fieldRecords.length} field & Pumble insight${fieldRecords.length === 1 ? "" : "s"}`
                            : "No field notes captured yet"}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setShowLogForm((v) => !v)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold cursor-pointer"
                          >
                            {showLogForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                            <span>{showLogForm ? "Close" : "Log Intel"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={onPumbleSync}
                            disabled={pumbleSyncing}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-[#5b4fe9] text-xs font-bold disabled:opacity-50 cursor-pointer"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${pumbleSyncing ? "animate-spin" : ""}`} />
                            <span>Sync Pumble</span>
                          </button>
                        </div>
                      </div>

                      {showLogForm && (
                        <form
                          onSubmit={onSubmitFieldIntel}
                          className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-3 rounded-2xl bg-indigo-50/40 border border-indigo-100/80"
                        >
                          <input
                            type="text"
                            value={intelCompetitor}
                            onChange={(e) => onIntelCompetitorChange(e.target.value)}
                            placeholder="Competitor (optional)"
                            className="sm:col-span-3 px-3 py-2 rounded-xl border border-indigo-100 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#5b4fe9]"
                          />
                          <input
                            type="text"
                            value={intelText}
                            onChange={(e) => onIntelTextChange(e.target.value)}
                            placeholder="Log rep objection, pricing feedback, or Pumble insight..."
                            className="sm:col-span-7 px-3 py-2 rounded-xl border border-indigo-100 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#5b4fe9]"
                          />
                          <button
                            type="submit"
                            disabled={intelSubmitting}
                            className="sm:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                          >
                            {intelSubmitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                            <span>Save</span>
                          </button>
                        </form>
                      )}

                      {fieldRecords.slice(0, 2).map((rec) => (
                        <div
                          key={rec.id}
                          className="rounded-2xl border border-indigo-100/80 bg-white/80 px-3.5 py-2.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#0f172a] truncate">
                              {rec.company_name || "General"} · {formatChannelLabel(rec.feedback_channel)}
                            </span>
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-indigo-50 text-[#5b4fe9] shrink-0">
                              {rec.aspect || rec.category}
                            </span>
                          </div>
                          <p className="text-xs text-[#334155] line-clamp-2">{rec.raw_quote}</p>
                        </div>
                      ))}
                    </div>
                  )}

                  {activeTab === "crm" && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#64748b]">
                          {crmSummary && crmSummary.total_deals > 0
                            ? `${crmSummary.total_deals} deals across ${crmSummary.competitors?.length || 0} competitor(s)`
                            : "Import CRM deals CSV to track win/loss"}
                        </span>
                        <div>
                          <input
                            ref={crmFileRef}
                            type="file"
                            accept=".csv,.tsv"
                            onChange={onCrmUpload}
                            className="hidden"
                          />
                          <button
                            type="button"
                            onClick={() => crmFileRef.current?.click()}
                            disabled={crmUploading}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                          >
                            {crmUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                            <span>Import CRM CSV</span>
                          </button>
                        </div>
                      </div>
                      {crmSummary && crmSummary.total_deals > 0 && (
                        <div className="grid grid-cols-3 gap-2">
                          <div className="rounded-xl bg-white/80 border border-indigo-100/80 px-3 py-2">
                            <div className="text-[10px] font-bold uppercase text-[#64748b]">Deals</div>
                            <div className="text-sm font-extrabold font-mono text-[#0f172a]">{crmSummary.total_deals}</div>
                          </div>
                          <div className="rounded-xl bg-white/80 border border-indigo-100/80 px-3 py-2">
                            <div className="text-[10px] font-bold uppercase text-[#64748b]">Win Rate</div>
                            <div className="text-sm font-extrabold font-mono text-[#0f172a]">
                              {crmSummary.overall_win_rate != null ? `${crmSummary.overall_win_rate}%` : "—"}
                            </div>
                          </div>
                          <div className="rounded-xl bg-white/80 border border-indigo-100/80 px-3 py-2">
                            <div className="text-[10px] font-bold uppercase text-[#64748b]">Lost ARR</div>
                            <div className="text-sm font-extrabold font-mono text-rose-600">
                              {formatArrCompact(crmSummary.total_lost_arr)}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {activeTab === "reviews" && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={reviewCompanyInput}
                          onChange={(e) => onReviewCompanyInputChange(e.target.value)}
                          placeholder="Competitor filter (optional)"
                          className="flex-1 min-w-[140px] px-3 py-1.5 rounded-xl border border-indigo-100 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#5b4fe9]"
                        />
                        <button
                          type="button"
                          onClick={onCollectReviews}
                          disabled={reviewCollecting}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                        >
                          {reviewCollecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                          <span>Collect Reviews</span>
                        </button>
                        <input
                          ref={reviewFileRef}
                          type="file"
                          accept=".csv,.tsv"
                          onChange={onReviewUpload}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => reviewFileRef.current?.click()}
                          disabled={reviewUploading}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-[#5b4fe9] text-xs font-bold disabled:opacity-50 cursor-pointer"
                        >
                          {reviewUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                          <span>CSV</span>
                        </button>
                      </div>
                      {feedbackThemes.length > 0 ? (
                        feedbackThemes.slice(0, 2).map((th) => (
                          <div key={th.id} className="rounded-2xl border border-indigo-100/80 bg-white/80 px-3.5 py-2 space-y-0.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-[#0f172a] truncate">
                                {th.company_name} — {th.theme_title}
                              </span>
                              <span className="font-mono text-[11px] font-bold text-[#5b4fe9] shrink-0">
                                {th.occurrence_count}x
                              </span>
                            </div>
                          </div>
                        ))
                      ) : reviewRecords.slice(0, 2).map((rec) => (
                        <div key={rec.id} className="rounded-2xl border border-indigo-100/80 bg-white/80 px-3.5 py-2 space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#0f172a] truncate">
                              {rec.company_name} · {formatChannelLabel(rec.feedback_channel)}
                            </span>
                            <span className={`text-[10px] font-bold capitalize px-2 py-0.5 rounded-full border ${sentimentBadgeClass(rec.sentiment)}`}>
                              {rec.sentiment || "neutral"}
                            </span>
                          </div>
                          <p className="text-xs text-[#334155] line-clamp-2">{rec.raw_quote}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
