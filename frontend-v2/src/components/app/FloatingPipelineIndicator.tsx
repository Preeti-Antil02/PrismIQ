"use client";

import * as React from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Lock } from "lucide-react";
import type { PipelineProgress } from "@/lib/api";
import { resolvePipelineStepIndex } from "./IntelligenceLoadingOrb";

interface FloatingPipelineIndicatorProps {
  pipeline: PipelineProgress | null;
  justCompleted?: boolean;
  targetCompany?: string;
}

const STEPS = [
  "Signal Collection",
  "Event Consolidation",
  "Strategic Analysis",
  "Overview Synthesis",
];

export function FloatingPipelineIndicator({
  pipeline,
  justCompleted = false,
  targetCompany = "Workspace",
}: FloatingPipelineIndicatorProps) {
  const [expanded, setExpanded] = React.useState(false);

  if (!pipeline?.is_active && !justCompleted) {
    return null;
  }

  const percent = justCompleted
    ? 100
    : Math.max(6, Math.min(99, pipeline?.progress_percent ?? 18));
  const activeIdx = justCompleted
    ? 4
    : resolvePipelineStepIndex(pipeline?.current_phase, pipeline?.status);

  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (percent / 100) * circumference;

  const activeStageLabel = justCompleted
    ? "Complete"
    : STEPS[Math.min(activeIdx, STEPS.length - 1)];

  return (
    <div
      className={`mb-4 rounded-2xl border backdrop-blur-md transition-all duration-300 shadow-sm ${
        justCompleted
          ? "bg-emerald-50/95 border-emerald-200 text-emerald-950"
          : "bg-white/95 border-indigo-200/90 text-slate-900"
      }`}
    >
      <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        {/* Left: Animated Progress Ring + Active Stage */}
        <div className="flex items-center gap-3 min-w-0">
          {justCompleted ? (
            <div className="w-9 h-9 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 animate-prism-pop shadow-xs">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          ) : (
            <div className="relative w-9 h-9 flex items-center justify-center shrink-0">
              <svg className="w-9 h-9 -rotate-90" viewBox="0 0 38 38">
                <circle
                  cx="19"
                  cy="19"
                  r={radius}
                  fill="none"
                  stroke="#E2E8F0"
                  strokeWidth="3.5"
                />
                <circle
                  cx="19"
                  cy="19"
                  r={radius}
                  fill="none"
                  stroke="#6366F1"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={strokeDashoffset}
                  className="transition-all duration-500"
                />
              </svg>
              <span className="absolute text-[9px] font-extrabold text-indigo-700">
                {percent}%
              </span>
            </div>
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                  justCompleted
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-indigo-50 text-indigo-700"
                }`}
              >
                {!justCompleted && (
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-600 animate-ping" />
                )}
                {activeStageLabel}
              </span>
              <span className="text-xs font-bold truncate">
                {justCompleted
                  ? `Intelligence sweep complete for ${targetCompany} — metrics updated`
                  : pipeline?.progress_message || `Sweeping ${targetCompany} competitors...`}
              </span>
            </div>

            {/* Slim animated gradient bar + live counters */}
            {!justCompleted && (
              <div className="mt-1.5 flex items-center gap-3 flex-wrap text-[11px] text-slate-500 font-medium">
                <div className="w-28 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-600 transition-all duration-500"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <span>
                  <strong className="text-slate-800">{pipeline?.signals_found ?? 0}</strong> Signals
                </span>
                <span>&bull;</span>
                <span>
                  <strong className="text-slate-800">{pipeline?.events_found ?? 0}</strong> Events Found
                </span>
                <span>&bull;</span>
                <span>
                  <strong className="text-slate-800">
                    {pipeline?.completed_companies ?? 0}/{pipeline?.total_companies ?? 0}
                  </strong>{" "}
                  Companies
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Right: Lock-until-ready badge + Expand chevron */}
        <div className="flex items-center gap-2 shrink-0">
          {!justCompleted && (
            <span
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 text-slate-600 text-[11px] font-semibold"
              title="Existing workspace metrics remain locked until the sweep completes at 100%"
            >
              <Lock className="w-3 h-3 text-indigo-500" />
              Updating on completion
            </span>
          )}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors"
            aria-label={expanded ? "Collapse pipeline details" : "Expand pipeline details"}
          >
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </div>
      </div>

      {/* Expandable Live Stepper Drawer */}
      {expanded && (
        <div className="px-4 pb-3 pt-2 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-2">
          {STEPS.map((label, idx) => {
            const done = idx < activeIdx;
            const current = idx === activeIdx && !justCompleted;
            return (
              <div
                key={label}
                className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                  done
                    ? "bg-emerald-50/70 border-emerald-200 text-emerald-800"
                    : current
                    ? "bg-indigo-50/80 border-indigo-200 text-indigo-800"
                    : "bg-slate-50 border-slate-200/70 text-slate-400"
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    done
                      ? "bg-emerald-500"
                      : current
                      ? "bg-indigo-600 animate-pulse"
                      : "bg-slate-300"
                  }`}
                />
                <span className="truncate">{label}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
