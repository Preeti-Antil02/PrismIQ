"use client";

import * as React from "react";
import { Check, Sparkles } from "lucide-react";
import type { PipelineProgress } from "@/lib/api";

interface IntelligenceLoadingOrbProps {
  mode?: "compact" | "pipeline";
  targetCompany?: string;
  pipeline?: PipelineProgress | null;
  label?: string;
  subtitle?: string;
}

const PIPELINE_STEPS = [
  { key: "collecting", label: "Signal Collection" },
  { key: "consolidating", label: "Event Consolidation" },
  { key: "analyzing", label: "Strategic Analysis" },
  { key: "synthesizing", label: "Overview Synthesis" },
] as const;

export function resolvePipelineStepIndex(phase?: string, status?: string): number {
  if (status === "completed" || phase === "completed") return 4;
  const p = (phase || "").toLowerCase();
  if (p === "synthesizing" || p === "generating_brief") return 3;
  if (p === "analyzing") return 2;
  if (p === "consolidating_events" || p === "consolidating" || p === "filtering_noise") return 1;
  return 0;
}

export function IntelligenceLoadingOrb({
  mode = "compact",
  targetCompany = "Workspace",
  pipeline,
  label,
  subtitle,
}: IntelligenceLoadingOrbProps) {
  const isPipeline = mode === "pipeline" || Boolean(pipeline?.is_active);
  const percent = isPipeline
    ? Math.max(6, Math.min(99, pipeline?.progress_percent ?? 18))
    : 45;
  const activeStepIdx = isPipeline
    ? resolvePipelineStepIndex(pipeline?.current_phase, pipeline?.status)
    : 1;

  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (percent / 100) * circumference;

  const heading =
    label ||
    (isPipeline
      ? pipeline?.current_phase === "analyzing"
        ? "Analyzing Strategic Impact..."
        : pipeline?.current_phase === "consolidating_events"
        ? "Consolidating Market Events..."
        : pipeline?.current_phase === "synthesizing" || pipeline?.current_phase === "generating_brief"
        ? "Synthesizing Intelligence Overview..."
        : `Collecting Market Signals for ${targetCompany}...`
      : `Loading ${targetCompany} Intelligence...`);

  const subtext =
    subtitle ||
    (isPipeline
      ? pipeline?.progress_message ||
        "Gathering real-time intelligence across tracked competitors before revealing your workspace."
      : "Synchronizing verified events, competitor signals, and strategic trends.");

  return (
    <div className="w-full flex items-center justify-center py-8 px-4">
      <div className="w-full max-w-2xl bg-white rounded-3xl border border-zinc-200/90 shadow-sm p-7 sm:p-9 relative overflow-hidden">
        {/* Subtle indigo/violet ambient backdrop */}
        <div
          className="pointer-events-none absolute -top-24 -right-24 w-64 h-64 rounded-full opacity-35 blur-3xl"
          style={{ background: "radial-gradient(circle, #818cf8 0%, transparent 70%)" }}
        />
        <div
          className="pointer-events-none absolute -bottom-24 -left-24 w-64 h-64 rounded-full opacity-25 blur-3xl"
          style={{ background: "radial-gradient(circle, #a855f7 0%, transparent 70%)" }}
        />

        <div className="relative flex flex-col items-center text-center">
          {/* Dual-Ring Orbital Circular Loader */}
          <div className="relative w-36 h-36 flex items-center justify-center mb-5">
            {/* Breathing halo */}
            <div className="absolute inset-3 rounded-full bg-indigo-500/10 animate-prism-halo" />

            {/* Outer rotating orbital comet ring */}
            <svg
              className="absolute inset-0 w-full h-full animate-prism-orbit"
              viewBox="0 0 128 128"
              fill="none"
            >
              <defs>
                <linearGradient id="prismCometGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#6366F1" stopOpacity="0" />
                  <stop offset="65%" stopColor="#6366F1" stopOpacity="0.6" />
                  <stop offset="100%" stopColor="#7C3AED" stopOpacity="1" />
                </linearGradient>
              </defs>
              <circle
                cx="64"
                cy="64"
                r="60"
                stroke="#E2E8F0"
                strokeWidth="1.5"
                strokeDasharray="4 6"
              />
              <path
                d="M 64 4 A 60 60 0 0 1 124 64"
                stroke="url(#prismCometGrad)"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <circle cx="124" cy="64" r="3.5" fill="#7C3AED" />
            </svg>

            {/* Middle SVG progress arc */}
            <svg className="w-28 h-28 -rotate-90" viewBox="0 0 120 120">
              <defs>
                <linearGradient id="prismArcGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stopColor="#6366F1" />
                  <stop offset="100%" stopColor="#7C3AED" />
                </linearGradient>
              </defs>
              <circle
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke="#F1F5F9"
                strokeWidth="6"
              />
              <circle
                cx="60"
                cy="60"
                r={radius}
                fill="none"
                stroke="url(#prismArcGrad)"
                strokeWidth="6"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                className="transition-all duration-700 ease-out"
              />
            </svg>

            {/* Center emblem + percentage */}
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              {isPipeline ? (
                <>
                  <span className="text-2xl font-extrabold tracking-tight text-slate-900">
                    {percent}%
                  </span>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">
                    Live
                  </span>
                </>
              ) : (
                <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
                  <Sparkles className="w-5 h-5" />
                </div>
              )}
            </div>
          </div>

          {/* Heading & Subtext */}
          <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 tracking-tight">
            {heading}
          </h2>
          <p className="mt-1.5 text-xs sm:text-sm text-slate-500 max-w-md leading-relaxed">
            {subtext}
          </p>

          {/* 4-Node Traveling Shimmer Flow Stepper */}
          <div className="w-full mt-7">
            <div className="grid grid-cols-4 gap-2 relative">
              {/* Background connector line */}
              <div className="hidden sm:block absolute top-4 left-[12%] right-[12%] h-0.5 bg-slate-200 overflow-hidden rounded-full">
                <div
                  className="h-full bg-gradient-to-r from-indigo-500 via-violet-500 to-indigo-400 transition-all duration-700 animate-prism-shimmer"
                  style={{ width: `${Math.min(100, (activeStepIdx / 3) * 100 + 18)}%` }}
                />
              </div>

              {PIPELINE_STEPS.map((step, idx) => {
                const isDone = idx < activeStepIdx;
                const isCurrent = idx === activeStepIdx;
                return (
                  <div key={step.key} className="relative z-10 flex flex-col items-center">
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold border transition-all duration-300 ${
                        isDone
                          ? "bg-emerald-500 border-emerald-500 text-white shadow-xs"
                          : isCurrent
                          ? "bg-indigo-600 border-indigo-600 text-white shadow-md shadow-indigo-500/30 ring-4 ring-indigo-100"
                          : "bg-white border-slate-200 text-slate-400"
                      }`}
                    >
                      {isDone ? <Check className="w-4 h-4" /> : idx + 1}
                    </div>
                    <span
                      className={`mt-2 text-[11px] font-semibold leading-tight ${
                        isDone
                          ? "text-emerald-700"
                          : isCurrent
                          ? "text-indigo-700 font-bold"
                          : "text-slate-400"
                      }`}
                    >
                      {step.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Live Telemetry Counters (shown when pipeline is active) */}
          {isPipeline && pipeline && (
            <div className="w-full grid grid-cols-2 sm:grid-cols-4 gap-2.5 mt-6">
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2.5 text-left">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Companies
                </div>
                <div className="text-sm font-extrabold text-slate-900 mt-0.5">
                  {pipeline.completed_companies ?? 0} / {pipeline.total_companies ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2.5 text-left">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Signals Found
                </div>
                <div className="text-sm font-extrabold text-indigo-600 mt-0.5">
                  {pipeline.signals_found ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2.5 text-left">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Events Found
                </div>
                <div className="text-sm font-extrabold text-violet-600 mt-0.5">
                  {pipeline.events_found ?? 0}
                </div>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2.5 text-left">
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  High-Priority
                </div>
                <div className="text-sm font-extrabold text-slate-900 mt-0.5">
                  {pipeline.high_priority_found ?? "--"}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
