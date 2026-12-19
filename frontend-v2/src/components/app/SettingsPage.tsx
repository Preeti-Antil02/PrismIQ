"use client";

import * as React from "react";
import Link from "next/link";
import {
  LogOut,
  RefreshCw,
  Play,
  Loader2,
  ArrowRight,
  Building2,
} from "lucide-react";
import { useWorkspace } from "./AppShell";
import { useAuth } from "@/lib/AuthContext";
import { formatRelativeTime } from "@/lib/timeUtils";
import {
  PrismCard,
  PrismButton,
} from "./PrismPrimitives";
import { TopicsManager } from "./TopicsManager";
import { DeliveryConfigForm } from "./DeliveryConfigForm";
import {
  fetchWorkspaceSettings,
  type WorkspaceSettings,
} from "@/lib/api";

export function SettingsPage() {
  const {
    targetCompany,
    tenantId,
    config: workspaceConfig,
    pipeline,
    triggerSweep,
    isSweeping,
    pipelineSyncVersion,
  } = useWorkspace();
  const { logout } = useAuth();

  const [refreshTrigger, setRefreshTrigger] = React.useState(0);
  const [settings, setSettings] = React.useState<WorkspaceSettings | null>(null);

  const loadSettings = React.useCallback(async () => {
    try {
      const data = await fetchWorkspaceSettings(tenantId);
      setSettings(data);
    } catch {
      // Keep page functional even if summary metadata fails
    }
  }, [tenantId, pipelineSyncVersion, refreshTrigger]);

  React.useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const trackedCount =
    workspaceConfig?.competitors?.length ?? settings?.tracked_companies_count ?? 0;
  const lastSyncIso = pipeline?.completed_at || pipeline?.updated_at || null;
  const lastSyncFormatted = lastSyncIso ? formatRelativeTime(lastSyncIso) : null;

  return (
    <div className="w-full space-y-6 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-[rgba(20,20,30,0.07)]">
        <div>
          <div className="app-eyebrow mb-2">
            <span className="app-dot" />
            Workspace Settings
          </div>
          <h1 className="app-title-lg">
            Settings for <span className="app-gradient-text">{targetCompany}</span>
          </h1>
          <p className="app-caption mt-1 max-w-2xl">
            Manage your workspace, monitoring topics, sweep cadence, and alert delivery.
          </p>
        </div>

        <PrismButton
          variant="light"
          size="sm"
          onClick={() => setRefreshTrigger((n) => n + 1)}
        >
          <RefreshCw className="w-3.5 h-3.5 text-[#70717a]" />
          <span>Refresh</span>
        </PrismButton>
      </div>

      {/* 1. Workspace & Competitors */}
      <PrismCard className="p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="app-title-sm">Workspace & Competitors</h3>
            <p className="text-xs text-[#64748b] mt-0.5">
              Active target company: <strong className="text-[#5b4fe9]">{targetCompany}</strong>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/app/workspace/watchlist"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-indigo-200/70 bg-indigo-50/60 hover:bg-indigo-50 text-xs font-bold text-[#5b4fe9] transition-colors"
            >
              <Building2 className="w-3.5 h-3.5" />
              <span>Manage {trackedCount} Competitors</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
        </div>
      </PrismCard>

      {/* 2. Intelligence Sweep Cadence */}
      <PrismCard className="p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="app-title-sm">Intelligence Sweep Cadence</h3>
            <p className="text-xs text-[#64748b] mt-0.5">
              {lastSyncFormatted
                ? `Last completed ${lastSyncFormatted.relative} (${lastSyncFormatted.full}).`
                : "Ready to run a live competitive intelligence sweep."}
            </p>
          </div>
          <PrismButton
            variant="dark"
            size="sm"
            onClick={triggerSweep}
            disabled={isSweeping || pipeline?.is_active}
          >
            {isSweeping || pipeline?.is_active ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{isSweeping || pipeline?.is_active ? "Sweeping..." : "Run Sweep Now"}</span>
          </PrismButton>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[rgba(20,20,30,0.06)]">
          <div className="p-3.5 rounded-xl bg-white/80 border border-indigo-100/80">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#9ca3af] block">
              Configured Cadence
            </span>
            <span className="text-sm font-bold text-[#0f172a] mt-0.5 block capitalize">
              {settings?.cadence || "Daily"} ({settings?.schedule || "Automated"})
            </span>
          </div>
          <div className="p-3.5 rounded-xl bg-white/80 border border-indigo-100/80">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#9ca3af] block">
              Monitored Competitors
            </span>
            <span className="text-sm font-bold text-[#0f172a] mt-0.5 block">
              {trackedCount} active {trackedCount === 1 ? "competitor" : "competitors"}
            </span>
          </div>
        </div>
      </PrismCard>

      {/* 3. Focus Topics & Keywords */}
      <TopicsManager refreshTrigger={refreshTrigger} />

      {/* 4. Delivery & Alerts */}
      <DeliveryConfigForm refreshTrigger={refreshTrigger} />

      {/* 5. End Session */}
      <div className="flex items-center justify-between p-6 rounded-2xl bg-white/85 border border-[rgba(20,20,30,0.08)] shadow-xs">
        <div>
          <div className="text-sm font-bold text-[#17171b]">End Session</div>
          <div className="text-xs text-[#70717a]">
            Sign out of this workstation and clear local session tokens.
          </div>
        </div>

        <PrismButton
          variant="light"
          onClick={logout}
          className="text-rose-600 hover:bg-rose-50 hover:border-rose-200"
        >
          <LogOut className="w-4 h-4" />
          <span>Sign Out</span>
        </PrismButton>
      </div>
    </div>
  );
}
