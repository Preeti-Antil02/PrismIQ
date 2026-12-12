"use client";

import * as React from "react";
import type { ECharts, EChartsCoreOption } from "echarts/core";
import { ensureEChartsRegistered } from "@/lib/echarts-setup";

export interface EChartClickParams {
  componentType?: string;
  seriesType?: string;
  seriesName?: string;
  name?: string;
  dataIndex?: number;
  data?: unknown;
  value?: unknown;
}

export interface EChartProps {
  option: EChartsCoreOption;
  className?: string;
  style?: React.CSSProperties;
  onChartClick?: (params: EChartClickParams) => void;
  ariaLabel?: string;
}

/**
 * Lightweight React 19 + Next.js client wrapper around tree-shaken `echarts/core`.
 * Handles ResizeObserver sizing, StrictMode safe init/dispose, and click events.
 */
export function EChart({
  option,
  className = "w-full h-[300px]",
  style,
  onChartClick,
  ariaLabel,
}: EChartProps) {
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const instanceRef = React.useRef<ECharts | null>(null);
  const clickHandlerRef = React.useRef(onChartClick);

  React.useEffect(() => {
    clickHandlerRef.current = onChartClick;
  }, [onChartClick]);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const echarts = ensureEChartsRegistered();
    const chart = echarts.init(el, undefined, { renderer: "canvas" });
    instanceRef.current = chart;

    const handleClick = (params: unknown) => {
      if (clickHandlerRef.current && params && typeof params === "object") {
        clickHandlerRef.current(params as EChartClickParams);
      }
    };
    chart.on("click", handleClick);

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            chart.resize();
          })
        : null;
    observer?.observe(el);

    return () => {
      observer?.disconnect();
      chart.off("click", handleClick);
      chart.dispose();
      instanceRef.current = null;
    };
  }, []);

  React.useEffect(() => {
    const chart = instanceRef.current;
    if (!chart) return;
    chart.setOption(option, { notMerge: true, lazyUpdate: false });
  }, [option]);

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel || "Interactive Trend Chart"}
      className={className}
      style={style}
    />
  );
}
