"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MotionConfig, motion } from "framer-motion";
import {
  LayoutGrid,
  FileText,
  CalendarDays,
  Radio,
  TrendingUp,
  Users,
  GitCompare,
  Radar,
  Compass,
  Building2,
  Bell,
  Settings,
  Menu,
  X,
  Play,
  CheckCircle2,
  Loader2,
  ChevronDown,
  LogOut,
  Sparkles,
  ExternalLink,
  Plus,
  MessageSquare,
  Target,
  AlertCircle,
  ArrowRight,
} from "lucide-react";
import { useAuth } from "@/lib/AuthContext";
import { createTenantToken, isValidUuid, DEFAULT_TENANT_ID } from "@/lib/auth";
import { formatRelativeTime } from "@/lib/timeUtils";
import {
  fetchWorkspaceConfig,
  fetchPipelineStatus,
  triggerPipelineRun,
  type PipelineProgress,
  type WorkspaceConfig,
} from "@/lib/api";
import {
  PrismEvidenceDrawer,
  type EvidenceItem,
  PrismCompanyBadge,
} from "./PrismPrimitives";
import { IntelligenceLoadingOrb } from "./IntelligenceLoadingOrb";

// ============================================================================
// Workspace Context & Known Test Tenants
// ============================================================================
export const AVAILABLE_WORKSPACES = [
  {
    tenant_id: "00000000-0000-0000-0000-000000000001",
    name: "Acme Corp Intelligence",
    target: "Acme Corp",
    sector: "Enterprise CRM & Cloud",
  },
  {
    tenant_id: "8553449a-c998-4727-be01-9aeb724038cb",
    name: "Meesho Competitive Intelligence",
    target: "Meesho",
    sector: "Social Commerce & Marketplace",
  },
  {
    tenant_id: "c8f13b91-46ef-4682-9975-f85764d8a12e",
    name: "Vercel Intelligence",
    target: "Vercel",
    sector: "Frontend Cloud & DX",
  },
  {
    tenant_id: "7b90477d-2524-4cf9-8e47-f389ec890ff7",
    name: "Flipkart Workspace",
    target: "Flipkart",
    sector: "E-Commerce",
  },
  {
    tenant_id: "6a4703ac-0b04-436a-b3b9-ef2bb4b7fa3f",
    name: "OpenAI Intelligence",
    target: "OpenAI",
    sector: "Frontier AI & LLMs",
  },
];

export interface WorkspaceItem {
  tenant_id: string;
  name: string;
  target: string;
  sector: string;
}

interface WorkspaceContextType {
  targetCompany: string;
  tenantId: string;
  config: WorkspaceConfig | null;
  pipeline: PipelineProgress | null;
  pipelineSyncVersion: number;
  pipelineJustCompleted: boolean;
  switchWorkspace: (tenantId: string) => void;
  triggerSweep: () => Promise<void>;
  isSweeping: boolean;
  refreshConfig: () => Promise<void>;
  allWorkspaces: WorkspaceItem[];
  startNewCompanyOnboarding: () => void;
}

const WorkspaceContext = React.createContext<WorkspaceContextType>({
  targetCompany: "Meesho",
  tenantId: "8553449a-c998-4727-be01-9aeb724038cb",
  config: null,
  pipeline: null,
  pipelineSyncVersion: 0,
  pipelineJustCompleted: false,
  switchWorkspace: () => { },
  triggerSweep: async () => { },
  isSweeping: false,
  refreshConfig: async () => { },
  allWorkspaces: AVAILABLE_WORKSPACES,
  startNewCompanyOnboarding: () => { },
});

export function useWorkspace() {
  return React.useContext(WorkspaceContext);
}

// ============================================================================
// Evidence Drawer Context
// ============================================================================
interface EvidenceContextType {
  openEvidence: (item: EvidenceItem) => void;
  closeEvidence: () => void;
}

const EvidenceContext = React.createContext<EvidenceContextType>({
  openEvidence: () => { },
  closeEvidence: () => { },
});

export function useAppEvidence() {
  return React.useContext(EvidenceContext);
}

// ============================================================================
// Navigation Links Configuration
// ============================================================================
const NAV_SECTIONS = [
  {
    title: "INTELLIGENCE",
    items: [
      { name: "Overview", href: "/app", icon: LayoutGrid },
      { name: "Brief", href: "/app/brief", icon: FileText },
      { name: "Events", href: "/app/events", icon: CalendarDays },
      { name: "Signals", href: "/app/signals", icon: Radio },
      { name: "Trends", href: "/app/trends", icon: TrendingUp },
    ],
  },
  {
    title: "COMPETITIVE INTELLIGENCE",
    items: [
      { name: "Competitors", href: "/app/competitors", icon: Users },
      { name: "Compare", href: "/app/compare", icon: GitCompare },
      { name: "Intelligence Explorer", href: "/app/intelligence-explorer", icon: Compass },
    ],
  },
  {
    title: "EXECUTION",
    items: [
      { name: "Action Center", href: "/app/actions", icon: Target },
    ],
  },
  {
    title: "RESEARCH & WORKSPACE",
    items: [
      { name: "Research Radar", href: "/app/research-radar", icon: Radar },
      { name: "Companies & Competitors", href: "/app/workspace/watchlist", icon: Building2 },
      { name: "Settings", href: "/app/workspace/settings", icon: Settings },
    ],
  },
];

// ============================================================================
// AppShell Component
// ============================================================================
export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { user, token, logout, isLoading: authLoading } = useAuth();

  const [mobileOpen, setMobileOpen] = React.useState(false);
  const sidebarRef = React.useRef<HTMLElement>(null);

  React.useEffect(() => {
    const sidebar = sidebarRef.current;
    if (!sidebar) return;

    // A tall sidebar travels with the page until its last card is visible.
    // A shorter sidebar stays directly below the 4rem context header.
    const updateSidebarHeight = () => {
      sidebar.style.setProperty("--app-sidebar-height", `${sidebar.getBoundingClientRect().height}px`);
    };
    updateSidebarHeight();
    const observer = new ResizeObserver(updateSidebarHeight);
    observer.observe(sidebar);
    return () => observer.disconnect();
  }, []);

  const [workspaceMenuOpen, setWorkspaceMenuOpen] = React.useState(false);
  const [activeTenantId, setActiveTenantId] = React.useState<string>(DEFAULT_TENANT_ID);
  const [workspaceHydrated, setWorkspaceHydrated] = React.useState(false);
  const [customWorkspaces, setCustomWorkspaces] = React.useState<
    Array<{ tenant_id: string; name: string; target: string; sector: string }>
  >([]);

  // Synchronize client-side tenant & custom workspaces after initial hydration to eliminate SSR mismatches
  React.useEffect(() => {
    try {
      const stored = localStorage.getItem("prismiq_active_tenant_id");
      if (stored && isValidUuid(stored)) {
        setActiveTenantId(stored);
      } else {
        const storedTok = localStorage.getItem("prismiq_tenant_token");
        if (storedTok && storedTok.includes(".")) {
          const payloadJson = window.atob(storedTok.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"));
          const payload = JSON.parse(payloadJson);
          if (payload?.sub && isValidUuid(payload.sub)) {
            localStorage.setItem("prismiq_active_tenant_id", payload.sub);
            setActiveTenantId(payload.sub);
          }
        }
      }
      const raw = localStorage.getItem("prismiq_custom_workspaces");
      if (raw) {
        setCustomWorkspaces(JSON.parse(raw));
      }
    } catch {
      // ignore
    } finally {
      setWorkspaceHydrated(true);
    }
  }, []);

  // Combine built-in workspaces with custom user-created workspaces
  const allWorkspaces = React.useMemo(() => {
    const combined = [...AVAILABLE_WORKSPACES];
    for (const cw of customWorkspaces) {
      if (!combined.some((w) => w.tenant_id === cw.tenant_id || (w.target && cw.target && w.target.toLowerCase() === cw.target.toLowerCase()))) {
        combined.push(cw);
      }
    }
    // Deduplicate by target name as well
    const seen = new Set<string>();
    return combined.filter((w) => {
      const key = (w.target || "").toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [customWorkspaces]);

  const [config, setConfig] = React.useState<WorkspaceConfig | null>(null);
  const [pipeline, setPipeline] = React.useState<PipelineProgress | null>(null);
  const [pipelineSyncVersion, setPipelineSyncVersion] = React.useState(0);
  const [pipelineJustCompleted, setPipelineJustCompleted] = React.useState(false);
  const [sweepNotice, setSweepNotice] = React.useState<{
    message: string;
    needsCompetitors?: boolean;
  } | null>(null);
  const completionTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    if (config?.has_competitors) {
      setSweepNotice(null);
    }
  }, [config?.has_competitors]);
  const [isSweeping, setIsSweeping] = React.useState(false);

  // Evidence Drawer state
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [drawerData, setDrawerData] = React.useState<EvidenceItem | null>(null);

  const openEvidence = React.useCallback((item: EvidenceItem) => {
    setDrawerData(item);
    setDrawerOpen(true);
  }, []);

  const closeEvidence = React.useCallback(() => {
    setDrawerOpen(false);
  }, []);

  // Fetch workspace configuration & target company
  const refreshConfig = React.useCallback(async () => {
    try {
      const cfg = await fetchWorkspaceConfig(activeTenantId);
      setConfig(cfg);
    } catch {
      // Graceful fallback
    }
  }, [activeTenantId]);

  // Auto-record active workspace if missing from list
  React.useEffect(() => {
    if (config?.target_company && activeTenantId) {
      const existsInAvailable = AVAILABLE_WORKSPACES.some((w) => w.tenant_id === activeTenantId);
      const existsInCustom = customWorkspaces.some((w) => w.tenant_id === activeTenantId);
      if (!existsInAvailable && !existsInCustom) {
        const newEntry = {
          tenant_id: activeTenantId,
          name: `${config.target_company} Intelligence`,
          target: config.target_company,
          sector: "Custom Workspace",
        };
        const updated = [...customWorkspaces, newEntry];
        setCustomWorkspaces(updated);
        try {
          localStorage.setItem("prismiq_custom_workspaces", JSON.stringify(updated));
        } catch {
          // ignore
        }
      }
    }
  }, [config, activeTenantId, customWorkspaces]);

  // Fetch pipeline status and bump sync version on progress or completion
  const isCheckingRef = React.useRef(false);
  const prevPipelineRef = React.useRef<PipelineProgress | null>(null);
  const checkPipeline = React.useCallback(async () => {
    if (isCheckingRef.current) return;
    isCheckingRef.current = true;
    try {
      const p = await fetchPipelineStatus(activeTenantId);
      const prev = prevPipelineRef.current;
      const didFinish = Boolean(prev?.is_active && !p.is_active);
      prevPipelineRef.current = p;
      setPipeline(p);
      if (didFinish) {
        setPipelineSyncVersion((v) => v + 1);
        if (p.status === "completed" || p.status === "idle") {
          setPipelineJustCompleted(true);
          if (completionTimerRef.current) clearTimeout(completionTimerRef.current);
          completionTimerRef.current = setTimeout(() => {
            setPipelineJustCompleted(false);
          }, 4000);
        }
      }
    } catch {
      // Graceful fallback
    } finally {
      isCheckingRef.current = false;
    }
  }, [activeTenantId]);

  React.useEffect(() => {
    prevPipelineRef.current = null;
  }, [activeTenantId]);

  React.useEffect(() => {
    if (!workspaceHydrated) return;
    refreshConfig();
    checkPipeline();
    const pollMs = pipeline?.is_active ? 1500 : 15000;
    const interval = setInterval(checkPipeline, pollMs);
    return () => clearInterval(interval);
  }, [workspaceHydrated, activeTenantId, refreshConfig, checkPipeline, pipeline?.is_active]);

  // Target company name - prioritize workspace configuration and known/custom workspace registry
  const targetCompany = React.useMemo(() => {
    const match = allWorkspaces.find((w) => w.tenant_id === activeTenantId);
    if (match) return match.target;
    if (config?.target_company) return config.target_company;
    return "Workspace";
  }, [config, activeTenantId, allWorkspaces]);

  // Switch workspace
  const switchWorkspace = React.useCallback(
    (newTenantId: string) => {
      setActiveTenantId(newTenantId);
      if (typeof window !== "undefined") {
        localStorage.setItem("prismiq_active_tenant_id", newTenantId);
        // Explicitly construct and store token for this specific tenant
        const token = createTenantToken(newTenantId);
        localStorage.setItem("prismiq_tenant_token", token);

        const ws = allWorkspaces.find((w) => w.tenant_id === newTenantId);
        const targetName = ws ? ws.target : "Workspace";
        localStorage.setItem(
          "prismiq_user",
          JSON.stringify({
            id: newTenantId,
            email: `${newTenantId.slice(0, 8)}@prismiq.ai`,
            name: `${targetName} Workspace`,
            tenant_id: newTenantId,
          })
        );
        localStorage.setItem("prismiq_target_company", targetName);
        setWorkspaceMenuOpen(false);
        const targetPath = pathname && pathname.startsWith("/app") ? pathname : "/app/overview";
        window.location.href = targetPath;
      }
    },
    [allWorkspaces, pathname]
  );

  // Start onboarding a brand new target company
  const startNewCompanyOnboarding = React.useCallback(() => {
    if (typeof window !== "undefined") {
      setWorkspaceMenuOpen(false);
      const newTid = crypto.randomUUID();
      localStorage.setItem("prismiq_active_tenant_id", newTid);
      const token = createTenantToken(newTid);
      localStorage.setItem("prismiq_tenant_token", token);
      localStorage.removeItem("prismiq_onboarding_state");
      localStorage.removeItem("prismiq_target_company");
      localStorage.setItem(
        "prismiq_user",
        JSON.stringify({
          id: newTid,
          email: `${newTid.slice(0, 8)}@prismiq.ai`,
          name: "New Workspace",
          tenant_id: newTid,
        })
      );
      router.push("/onboarding?new=1");
    }
  }, [router]);


  // Trigger sweep
  const triggerSweep = React.useCallback(async () => {
    const hasConfiguredCompetitors = Boolean(
      config?.has_competitors || (config?.competitors && config.competitors.length > 0)
    );
    if (config && !hasConfiguredCompetitors) {
      setSweepNotice({
        message: "Select and confirm at least one competitor before running a Sweep.",
        needsCompetitors: true,
      });
      return;
    }

    setSweepNotice(null);
    setIsSweeping(true);
    try {
      await triggerPipelineRun(false, undefined, activeTenantId);
      await checkPipeline();
    } catch (err: any) {
      setSweepNotice({
        message: err?.message || "Unable to start Sweep right now. Please try again.",
        needsCompetitors: err?.code === "MISSING_COMPETITORS",
      });
    } finally {
      setIsSweeping(false);
    }
  }, [checkPipeline, activeTenantId, config]);

  return (
    <WorkspaceContext.Provider
      value={{
        targetCompany,
        tenantId: activeTenantId,
        config,
        pipeline,
        pipelineSyncVersion,
        pipelineJustCompleted,
        switchWorkspace,
        triggerSweep,
        isSweeping,
        refreshConfig,
        allWorkspaces,
        startNewCompanyOnboarding,
      }}
    >
      <EvidenceContext.Provider value={{ openEvidence, closeEvidence }}>
        <MotionConfig reducedMotion="user">
          <div className="prismiq-app-root relative isolate bg-[#eef0ff] min-h-screen flex flex-col antialiased text-[#0f172a]">
            {/* Full-Bleed Luminous Lavender Orbital Backdrop (spans 100% viewport behind sidebar + content) */}
            <div
              aria-hidden="true"
              className="fixed inset-0 z-0 pointer-events-none overflow-hidden bg-[#eef0ff]"
            >
              <motion.img
                src="/images/prismiq-orbital-backdrop.jpg"
                alt=""
                initial={{ scale: 1 }}
                animate={{ scale: [1, 1.03, 1] }}
                transition={{ duration: 24, repeat: Infinity, ease: "easeInOut" }}
                className="w-full h-full object-cover object-center opacity-95 select-none"
              />
              <div className="absolute inset-0 bg-gradient-to-br from-white/25 via-transparent to-indigo-200/20" />
            </div>

            {/* Top Context Header Bar */}
            <header className="sticky top-0 z-30 h-16 border-b border-white/60 bg-white/55 backdrop-blur-xl px-4 sm:px-6 flex items-center justify-between shadow-[0_2px_16px_rgba(79,70,229,0.04)]">
              <div className="flex items-center gap-3 sm:gap-6">
                {/* Mobile menu trigger */}
                <button
                  type="button"
                  onClick={() => setMobileOpen(true)}
                  className="md:hidden p-2 text-[#70717a] hover:text-[#17171b] rounded-lg hover:bg-zinc-100"
                  aria-label="Open navigation menu"
                >
                  <Menu className="w-5 h-5" />
                </button>

                {/* Brand Logo matching Landing Page */}
                <Link href="/app" className="flex items-center gap-2.5 group">
                  <svg viewBox="0 0 42 42" className="w-7 h-7 flex-shrink-0">
                    <defs>
                      <linearGradient id="prismShellGrad" x1="0" y1="0" x2="1" y2="1">
                        <stop stopColor="#5A72FF" />
                        <stop offset=".52" stopColor="#8B4DFF" />
                        <stop offset="1" stopColor="#FF83C8" />
                      </linearGradient>
                    </defs>
                    <path d="M21 3 37 31 21 39 5 31Z" fill="url(#prismShellGrad)" />
                    <path d="M21 3 21 39 5 31Z" fill="#62DDF2" opacity=".85" />
                    <path d="M21 26 37 31 21 39Z" fill="#FF72C2" opacity=".6" />
                  </svg>
                  <div className="flex flex-col">
                    <span className="font-extrabold text-sm tracking-tight text-[#17171b]">
                      PrismIQ
                    </span>
                    <span className="text-[10px] font-semibold text-[#9ca3af] -mt-1 hidden sm:inline">
                      Decision Intelligence
                    </span>
                  </div>
                </Link>

                <div className="hidden sm:block h-5 w-[1px] bg-[rgba(20,20,30,0.1)]" />

                {/* Target Company Badge with Workspace Switcher */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setWorkspaceMenuOpen(!workspaceMenuOpen)}
                    className="flex items-center gap-2 px-3 py-1.5 rounded-xl border border-[rgba(20,20,30,0.08)] bg-zinc-50 hover:bg-zinc-100/80 transition-all text-left"
                  >
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#9ca3af]">
                      Target:
                    </span>
                    <span className="font-bold text-xs text-[#17171b]" suppressHydrationWarning>
                      {targetCompany}
                    </span>
                    <ChevronDown className="w-3.5 h-3.5 text-[#9ca3af]" />
                  </button>

                  {/* Workspace Dropdown */}
                  {workspaceMenuOpen && (
                    <>
                      {/* Backdrop to close on click outside */}
                      <div
                        className="fixed inset-0 z-40"
                        onClick={() => setWorkspaceMenuOpen(false)}
                      />
                      <div className="absolute left-0 mt-2 w-72 rounded-2xl bg-white border border-[rgba(20,20,30,0.09)] shadow-xl p-2 z-50 animate-in fade-in zoom-in-95 duration-150">
                        <div className="px-3 py-2 border-b border-zinc-100">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-[#9ca3af]">
                            Select Active Workspace
                          </div>
                          <div className="text-xs text-[#70717a]">
                            Click company to open and load workspace
                          </div>
                        </div>
                        <div className="py-1 space-y-1 max-h-64 overflow-y-auto">
                          {allWorkspaces.map((ws) => (
                            <button
                              key={ws.tenant_id}
                              onClick={() => switchWorkspace(ws.tenant_id)}
                              className={`w-full text-left px-3 py-2.5 rounded-xl text-xs transition-colors flex items-center justify-between cursor-pointer ${activeTenantId === ws.tenant_id
                                ? "bg-purple-50 font-bold text-[#6e57dc] border border-purple-200/60"
                                : "hover:bg-zinc-50 text-[#374151]"
                                }`}
                            >
                              <div>
                                <div className="font-bold text-sm text-[#17171b]">{ws.target}</div>
                                <div className="text-[11px] text-[#9ca3af]">{ws.sector}</div>
                              </div>
                              {activeTenantId === ws.tenant_id && (
                                <CheckCircle2 className="w-4 h-4 text-[#6e57dc]" />
                              )}
                            </button>
                          ))}
                        </div>

                        {/* Action to Onboard a New Company */}
                        <div className="pt-2 mt-1 border-t border-zinc-100">
                          <button
                            type="button"
                            onClick={() => {
                              setWorkspaceMenuOpen(false);
                              startNewCompanyOnboarding();
                            }}
                            className="w-full text-left px-3 py-2 rounded-xl text-xs font-bold text-purple-700 bg-purple-50/80 hover:bg-purple-100 transition-colors flex items-center gap-2 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>+ Set Up Another Company</span>
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* Right Side Actions */}
              <div className="flex items-center gap-3">
                {/* Pipeline Status Indicator */}
                <div className="hidden lg:flex items-center gap-2 px-3 py-1.5 rounded-full border border-[rgba(20,20,30,0.08)] bg-white text-xs">
                  <span
                    className={`w-2 h-2 rounded-full ${pipeline?.is_active
                      ? "bg-amber-500 animate-pulse"
                      : "bg-emerald-500"
                      }`}
                  />
                  <span className="text-[11px] font-semibold text-[#595a63]">
                    {pipeline?.is_active
                      ? `Sweeping: ${pipeline.current_phase || "Active"}`
                      : pipeline?.completed_at || pipeline?.updated_at
                        ? `Synced ${formatRelativeTime(pipeline.completed_at || pipeline.updated_at).relative}`
                        : "Monitoring Ready"}
                  </span>
                </div>

                {/* Sweep Trigger Button */}
                <button
                  type="button"
                  onClick={triggerSweep}
                  disabled={isSweeping || pipeline?.is_active}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-white/70 bg-white/80 hover:bg-white text-xs font-bold text-[#0f172a] shadow-xs backdrop-blur-md transition-all disabled:opacity-50 cursor-pointer"
                >
                  {isSweeping || pipeline?.is_active ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5b4fe9]" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-[#5b4fe9]" />
                  )}
                  <span>Sweep</span>
                </button>

                {/* User Avatar / Logout */}
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-[#6e57dc] to-[#72d7e8] flex items-center justify-center font-bold text-white text-xs shadow-xs">
                    {targetCompany && targetCompany !== "Workspace"
                      ? targetCompany.charAt(0).toUpperCase()
                      : user?.name
                        ? user.name.charAt(0).toUpperCase()
                        : "P"}
                  </div>
                  <button
                    type="button"
                    onClick={logout}
                    className="p-1.5 text-[#9ca3af] hover:text-[#17171b] rounded-lg hover:bg-zinc-100 transition-colors"
                    title="Sign out"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </header>

            {/* Body Container */}
            <div className="flex-1 flex min-h-0 relative z-10">
              {/* Desktop Persistent Sidebar */}
              <aside
                ref={sidebarRef}
                style={{ top: "min(4rem, calc(100dvh - var(--app-sidebar-height, 0px)))" }}
                className="sticky hidden md:flex self-start flex-col w-[264px] min-h-[calc(100dvh-4rem)] border-r border-white/60 bg-white/52 backdrop-blur-xl px-4 py-5 shrink-0"
              >
                <nav className="space-y-6">
                  {NAV_SECTIONS.map((section) => (
                    <div key={section.title}>
                      <div className="px-3 text-[11px] font-extrabold tracking-wider uppercase text-[#9ca3af] mb-2">
                        {section.title}
                      </div>
                      <ul className="space-y-1.5">
                        {section.items.map((item) => {
                          const Icon = item.icon;
                          const isActive =
                            pathname === item.href ||
                            (item.href !== "/app" && pathname.startsWith(item.href));
                          return (
                            <li key={item.name} className="relative">
                              <Link
                                href={item.href}
                                className={`relative flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-[13px] font-semibold transition-colors ${isActive
                                  ? "text-[#5b4fe9] font-bold"
                                  : "text-[#475569] hover:text-[#0f172a] hover:bg-white/60"
                                  }`}
                              >
                                {isActive && (
                                  <motion.span
                                    layoutId="prismiq-nav-pill"
                                    transition={{ type: "spring", stiffness: 380, damping: 32 }}
                                    className="absolute inset-0 rounded-xl bg-indigo-50/90 border border-indigo-200/60 shadow-xs -z-10"
                                  />
                                )}
                                <Icon
                                  className={`w-[17px] h-[17px] relative z-10 ${isActive ? "text-[#5b4fe9]" : "text-[#64748b]"
                                    }`}
                                />
                                <span className="relative z-10">{item.name}</span>
                              </Link>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}
                </nav>

                {/* Bottom Target Information Card */}
                <div className="pt-6 mt-auto">
                  <div className="p-3.5 rounded-2xl bg-gradient-to-br from-purple-50/70 via-white to-purple-50/30 border border-purple-100 text-xs shadow-2xs">
                    <div className="flex items-center gap-1.5 font-bold text-[#6e57dc] mb-1">
                      <Sparkles className="w-3.5 h-3.5 text-[#6e57dc]" />
                      <span>Workspace Active</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-extrabold text-[#17171b] truncate text-sm" suppressHydrationWarning>
                          {targetCompany}
                        </div>
                        <div className="text-[11px] text-[#70717a] mt-0.5 truncate max-w-[165px]">
                          {pipeline?.is_active
                            ? `Sweeping ${pipeline.completed_companies || 0}/${pipeline.total_companies || "?"} rivals...`
                            : pipeline?.completed_at || pipeline?.updated_at
                              ? `Live sync · ${formatRelativeTime(pipeline.completed_at || pipeline.updated_at).relative}`
                              : "Ready for initial sync"}
                        </div>
                      </div>
                      <span className="w-2 h-2 rounded-full bg-emerald-500 shadow-xs shrink-0" title="Synchronized" />
                    </div>
                  </div>
                </div>
              </aside>

              {/* Mobile Drawer */}
              {mobileOpen && (
                <div className="fixed inset-0 z-50 md:hidden flex">
                  <div
                    className="fixed inset-0 bg-black/25 backdrop-blur-xs"
                    onClick={() => setMobileOpen(false)}
                  />
                  <div className="relative w-72 max-w-full bg-white h-full p-4 overflow-y-auto z-10 flex flex-col shadow-2xl">
                    <div className="flex items-center justify-between pb-4 mb-4 border-b border-zinc-100">
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-sm text-[#17171b]">PrismIQ</span>
                        <span className="text-[10px] text-[#9ca3af]">Navigation</span>
                      </div>
                      <button
                        onClick={() => setMobileOpen(false)}
                        className="p-1.5 text-[#9ca3af] hover:text-[#17171b] rounded-lg hover:bg-zinc-100"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    <nav className="space-y-6">
                      {NAV_SECTIONS.map((section) => (
                        <div key={section.title}>
                          <div className="px-3 text-[10px] font-extrabold tracking-wider uppercase text-[#9ca3af] mb-2">
                            {section.title}
                          </div>
                          <ul className="space-y-1">
                            {section.items.map((item) => {
                              const Icon = item.icon;
                              const isActive =
                                pathname === item.href ||
                                (item.href !== "/app" && pathname.startsWith(item.href));
                              return (
                                <li key={item.name}>
                                  <Link
                                    href={item.href}
                                    onClick={() => setMobileOpen(false)}
                                    className={`flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold ${isActive
                                      ? "bg-purple-50 text-[#6e57dc] font-bold"
                                      : "text-[#595a63] hover:text-[#17171b]"
                                      }`}
                                  >
                                    <Icon className="w-4 h-4" />
                                    <span>{item.name}</span>
                                  </Link>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      ))}
                    </nav>
                  </div>
                </div>
              )}

              {/* Main Content Viewport */}
              <main
                className={`flex-1 min-w-0 overflow-y-auto w-full max-w-none ${pathname === "/app" || pathname === "/app/overview"
                    ? "px-3 sm:px-4 lg:px-5 py-3 sm:py-3.5"
                    : "px-3 sm:px-4 lg:px-5 py-4 sm:py-5"
                  }`}
              >
                {sweepNotice && (
                  <div
                    role="alert"
                    className="mb-4 rounded-2xl border border-amber-200/90 bg-amber-50/95 backdrop-blur-md px-4 py-3 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-start sm:items-center gap-2.5 text-xs font-semibold text-amber-950">
                      <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
                      <span>{sweepNotice.message}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                      {sweepNotice.needsCompetitors && (
                        <Link
                          href="/app/competitors"
                          onClick={() => setSweepNotice(null)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#5b4fe9] hover:bg-[#4f46e5] text-white text-xs font-bold transition-colors"
                        >
                          <Users className="w-3.5 h-3.5" />
                          <span>Select Competitors</span>
                          <ArrowRight className="w-3 h-3" />
                        </Link>
                      )}
                      <button
                        type="button"
                        onClick={() => setSweepNotice(null)}
                        aria-label="Dismiss notice"
                        className="p-1 rounded-lg text-amber-700 hover:bg-amber-100 transition-colors cursor-pointer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}
                {workspaceHydrated ? (
                  children
                ) : (
                  <IntelligenceLoadingOrb
                    mode="compact"
                    targetCompany={targetCompany}
                    label="Initializing Workspace..."
                    subtitle="Restoring active workspace context and verified intelligence."
                  />
                )}
              </main>
            </div>

            {/* Global Evidence Drawer */}
            <PrismEvidenceDrawer
              isOpen={drawerOpen}
              onClose={closeEvidence}
              data={drawerData}
            />
          </div>
        </MotionConfig>
      </EvidenceContext.Provider>
    </WorkspaceContext.Provider>
  );
}
