import type { EChartsCoreOption } from "echarts/core";
import type { TimelineNode, TrendDetailRecord, TrendRecord } from "./api";
import type {
  ExtractedTheme,
  StreamBucketPoint,
  StreamEventCallout,
} from "./trends-analytics";

const MOMENTUM_LABELS: Record<string, string> = {
  surging: "Surging",
  building: "Building",
  fading: "Fading",
  stable: "Stable",
  transient: "Transient",
};

function momentumDisplayLabel(key?: string | null): string {
  const norm = String(key || "transient").toLowerCase();
  return MOMENTUM_LABELS[norm] || "Transient";
}

const MOMENTUM_COLORS: Record<string, string> = {
  surging: "#10b981",
  building: "#5b4fe9",
  fading: "#f59e0b",
  stable: "#0ea5e9",
  transient: "#a855f7",
};

const RIVER_PALETTE = [
  "#10b981",
  "#5b4fe9",
  "#0ea5e9",
  "#f59e0b",
  "#ec4899",
  "#8b5cf6",
];

const GLASS_TOOLTIP_BASE = {
  backgroundColor: "rgba(255, 255, 255, 0.96)",
  borderColor: "rgba(99, 102, 241, 0.28)",
  borderWidth: 1,
  padding: [10, 14],
  textStyle: {
    color: "#0f172a",
    fontSize: 12,
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
  },
  extraCssText:
    "backdrop-filter: blur(12px); border-radius: 14px; box-shadow: 0 14px 36px rgba(79, 70, 229, 0.16); max-width: 320px; white-space: normal;",
};

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function truncateLabel(text: string, maxLen: number): string {
  const clean = String(text || "")
    .replace(/[\u2018\u2019]/g, "'")
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function normalizeChannelMix(breakdown?: Record<string, number>): {
  news: number;
  research: number;
  github: number;
  hiring: number;
  pricing: number;
} {
  const mix = { news: 0, research: 0, github: 0, hiring: 0, pricing: 0 };
  if (!breakdown) return mix;
  for (const [k, rawVal] of Object.entries(breakdown)) {
    const val = Number(rawVal) || 0;
    const lk = k.toLowerCase();
    if (lk.includes("news")) mix.news += val;
    else if (lk.includes("research")) mix.research += val;
    else if (lk.includes("git")) mix.github += val;
    else if (lk.includes("hir") || lk.includes("job")) mix.hiring += val;
    else if (lk.includes("pric")) mix.pricing += val;
  }
  return mix;
}

export interface BubbleDatum {
  value: [number, number, number];
  clusterId: string;
  title: string;
  category: string;
  momentumKey: string;
  momentumLabel: string;
  companies: string[];
  storyCount: number;
  relevancePct: number;
  vector: [number, number, number];
  isSelected: boolean;
  itemStyle?: Record<string, unknown>;
}

/**
 * Build ECharts option for Strategic Trend Bubble Matrix using `effectScatter`
 * (pulsing ripples for Surging/Building & selected trend) and `scatter` with
 * built-in hover-dimming (`emphasis.focus = 'series'`) and PNG export.
 */
export function buildBubbleMatrixOption(
  trends: TrendRecord[],
  selectedTrendId: string | null,
  momentumFilter: string = "all"
): EChartsCoreOption {
  const filtered = (trends || [])
    .filter(
      (t) =>
        momentumFilter === "all" ||
        String(t.momentum?.label || "").toLowerCase() === momentumFilter
    )
    .slice(0, 24);

  const maxStories = Math.max(
    ...filtered.map((t) => t.distinct_story_count || 1),
    5
  );
  const maxBreadth = Math.max(
    ...filtered.map((t) => Math.max(t.companies_involved?.length || 1, 1)),
    2
  );

  // Deterministic anti-collision nudge per (breadth, storyCount) bucket
  const bucketSeen = new Map<string, number>();

  const pulsingData: BubbleDatum[] = [];
  const staticGroups: Record<string, BubbleDatum[]> = {
    fading: [],
    stable: [],
    transient: [],
  };

  for (const t of filtered) {
    const breadth = Math.max(t.companies_involved?.length || 1, 1);
    const stories = Math.max(t.distinct_story_count || 1, 1);
    const key = `${breadth}:${stories}`;
    const seenIdx = bucketSeen.get(key) || 0;
    bucketSeen.set(key, seenIdx + 1);

    const angle = (seenIdx * 2.39996) % (Math.PI * 2);
    const radius = seenIdx === 0 ? 0 : Math.min(0.32, 0.11 + seenIdx * 0.045);
    const xPos = Number(
      Math.max(0.65, breadth + Math.cos(angle) * radius).toFixed(2)
    );
    const yPos = Number(
      Math.max(0.6, stories + Math.sin(angle) * radius * (maxStories * 0.06)).toFixed(2)
    );

    const momentumKey = String(t.momentum?.label || "transient").toLowerCase();
    const momentumLabel = momentumDisplayLabel(momentumKey);
    const isSelected = t.cluster_id === selectedTrendId;
    const relevancePct = Math.round((t.relevance_score || 0.5) * 100);
    const color = MOMENTUM_COLORS[momentumKey] || MOMENTUM_COLORS.transient;
    const vector: [number, number, number] =
      Array.isArray(t.momentum?.vector) && t.momentum.vector.length === 3
        ? [
            Number(t.momentum.vector[0]) || 0,
            Number(t.momentum.vector[1]) || 0,
            Number(t.momentum.vector[2]) || 0,
          ]
        : [0, 0, stories];

    const datum: BubbleDatum = {
      value: [xPos, yPos, relevancePct],
      clusterId: t.cluster_id,
      title: t.representative_title || t.trend_name || t.cluster_id,
      category: t.primary_category || "Market Trend",
      momentumKey,
      momentumLabel,
      companies: t.companies_involved || [],
      storyCount: stories,
      relevancePct,
      vector,
      isSelected,
      itemStyle: {
        color,
        opacity: isSelected ? 0.96 : 0.82,
        borderColor: isSelected ? "#0f172a" : "#ffffff",
        borderWidth: isSelected ? 2.5 : 1.5,
        shadowBlur: isSelected ? 16 : 6,
        shadowColor: isSelected ? "rgba(91, 79, 233, 0.45)" : "rgba(15, 23, 42, 0.14)",
      },
    };

    if (isSelected || momentumKey === "surging" || momentumKey === "building") {
      pulsingData.push(datum);
    } else {
      const groupKey = staticGroups[momentumKey] ? momentumKey : "transient";
      staticGroups[groupKey].push(datum);
    }
  }

  const symbolSizeFn = (val: number[]) => {
    const rel = Number(val?.[2] ?? 50);
    const stories = Number(val?.[1] ?? 1);
    const size = 18 + (rel / 100) * 14 + Math.min(14, (stories / maxStories) * 14);
    return Math.round(size);
  };

  return {
    animationDuration: 550,
    animationEasing: "cubicOut",
    toolbox: {
      right: 6,
      top: 0,
      feature: {
        saveAsImage: {
          title: "Save PNG",
          name: "prismiq-trend-bubbles",
          pixelRatio: 2,
        },
      },
      iconStyle: {
        borderColor: "#64748b",
      },
    },
    grid: {
      left: 44,
      right: 22,
      top: 32,
      bottom: 36,
    },
    tooltip: {
      trigger: "item",
      ...GLASS_TOOLTIP_BASE,
      formatter: (params: { data?: BubbleDatum }) => {
        const d = params?.data;
        if (!d) return "";
        const color = MOMENTUM_COLORS[d.momentumKey] || "#5b4fe9";
        const rivals =
          d.companies.slice(0, 4).map(escapeHtml).join(", ") +
          (d.companies.length > 4 ? ` +${d.companies.length - 4}` : "");
        return `
          <div style="font-family: Inter, sans-serif;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
              <span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:700;background:${color}18;color:${color};border:1px solid ${color}40;">
                ${escapeHtml(d.momentumLabel)} · ${escapeHtml(d.category)}
              </span>
              <span style="font-size:11px;font-weight:700;color:#5b4fe9;">${d.relevancePct}% rel</span>
            </div>
            <div style="font-size:12px;font-weight:700;color:#0f172a;line-height:1.35;margin-bottom:6px;">
              ${escapeHtml(d.title)}
            </div>
            <div style="font-size:11px;color:#475569;line-height:1.4;">
              <div><strong>${d.storyCount}</strong> stories · Velocity <code>[${d.vector.join("·")}]</code></div>
              <div>Rivals: <strong>${rivals || "Tracked Market"}</strong></div>
            </div>
            <div style="margin-top:6px;font-size:10px;font-weight:700;color:#5b4fe9;">Click bubble to inspect swimlanes →</div>
          </div>
        `;
      },
    },
    xAxis: {
      type: "value",
      name: "Competitor Breadth (Rivals)",
      nameLocation: "middle",
      nameGap: 22,
      nameTextStyle: { color: "#64748b", fontSize: 10, fontWeight: 700 },
      min: 0.4,
      max: Math.max(maxBreadth + 0.6, 2.6),
      minInterval: 1,
      axisLine: { lineStyle: { color: "rgba(99, 102, 241, 0.22)" } },
      axisLabel: { color: "#64748b", fontSize: 10 },
      splitLine: { lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.12)" } },
    },
    yAxis: {
      type: "value",
      name: "Stories",
      nameTextStyle: { color: "#64748b", fontSize: 10, fontWeight: 700 },
      min: 0,
      minInterval: 1,
      axisLine: { show: false },
      axisLabel: { color: "#64748b", fontSize: 10 },
      splitLine: { lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.12)" } },
    },
    series: [
      {
        name: "Active / Surging",
        type: "effectScatter",
        rippleEffect: {
          brushType: "stroke",
          scale: 3.2,
          period: 3.4,
        },
        symbolSize: symbolSizeFn,
        data: pulsingData,
        emphasis: {
          focus: "series",
          scale: 1.22,
        },
        label: {
          show: true,
          formatter: (p: { data?: BubbleDatum }) => String(p?.data?.storyCount ?? ""),
          color: "#ffffff",
          fontWeight: "bold",
          fontSize: 10,
        },
        universalTransition: true,
      },
      ...Object.entries(staticGroups).map(([groupName, data]) => ({
        name: momentumDisplayLabel(groupName),
        type: "scatter",
        symbolSize: symbolSizeFn,
        data,
        emphasis: {
          focus: "series",
          scale: 1.22,
        },
        label: {
          show: true,
          formatter: (p: { data?: BubbleDatum }) => String(p?.data?.storyCount ?? ""),
          color: "#ffffff",
          fontWeight: "bold",
          fontSize: 10,
        },
        universalTransition: true,
      })),
    ],
  };
}

/**
 * Build ECharts `themeRiver` streamgraph option showing top storylines
 * swelling/shrinking over `2w Ago`, `1w Ago`, and `Current Week`.
 */
export function buildThemeRiverOption(trends: TrendRecord[]): {
  option: EChartsCoreOption;
  nameToClusterId: Record<string, string>;
} {
  const top = [...(trends || [])]
    .sort((a, b) => {
      const sA = (a.momentum?.vector || []).reduce((acc, v) => acc + (Number(v) || 0), 0);
      const sB = (b.momentum?.vector || []).reduce((acc, v) => acc + (Number(v) || 0), 0);
      return sB - sA || (b.distinct_story_count || 0) - (a.distinct_story_count || 0);
    })
    .slice(0, 5);

  const nameToClusterId: Record<string, string> = {};
  const riverData: Array<[string, number, string]> = [];
  const weekBuckets = ["2026-01-01", "2026-01-08", "2026-01-15"];
  const bucketLabels: Record<string, string> = {
    "2026-01-01": "2w Ago",
    "2026-01-08": "1w Ago",
    "2026-01-15": "Current",
  };

  top.forEach((t, idx) => {
    const shortName = `${truncateLabel(
      t.representative_title || t.trend_name || t.cluster_id,
      30
    )} (${idx + 1})`;
    nameToClusterId[shortName] = t.cluster_id;
    const vec =
      Array.isArray(t.momentum?.vector) && t.momentum.vector.length === 3
        ? t.momentum.vector.map((v) => Number(v) || 0)
        : [0, 0, t.distinct_story_count || 0];

    weekBuckets.forEach((dateStr, wIdx) => {
      riverData.push([dateStr, Math.max(0, vec[wIdx]), shortName]);
    });
  });

  const option: EChartsCoreOption = {
    color: RIVER_PALETTE,
    animationDuration: 600,
    toolbox: {
      right: 6,
      top: 0,
      feature: {
        saveAsImage: {
          title: "Save PNG",
          name: "prismiq-storyline-stream",
          pixelRatio: 2,
        },
      },
      iconStyle: { borderColor: "#64748b" },
    },
    tooltip: {
      trigger: "axis",
      axisPointer: {
        type: "line",
        lineStyle: { color: "rgba(91, 79, 233, 0.35)", width: 1.5, type: "dashed" },
      },
      ...GLASS_TOOLTIP_BASE,
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [];
        if (list.length === 0) return "";
        const dateKey = String((list[0] as { data?: [string, number, string] })?.data?.[0] || "").slice(0, 10);
        const header = bucketLabels[dateKey] || dateKey;
        const rows = list
          .map((item) => {
            const p = item as { color?: string; data?: [string, number, string] };
            const val = p.data?.[1] ?? 0;
            const name = p.data?.[2] ?? "";
            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px;font-size:11px;">
              <span style="display:inline-flex;align-items:center;gap:6px;color:#334155;">
                <span style="width:8px;height:8px;border-radius:999px;background:${escapeHtml(p.color || "#5b4fe9")};"></span>
                ${escapeHtml(name)}
              </span>
              <strong style="color:#0f172a;">${val}</strong>
            </div>`;
          })
          .join("");
        return `<div><div style="font-size:11px;font-weight:800;color:#5b4fe9;margin-bottom:4px;">${escapeHtml(header)} Story Velocity</div>${rows}</div>`;
      },
    },
    legend: {
      bottom: 0,
      type: "scroll",
      textStyle: { color: "#475569", fontSize: 10 },
      itemWidth: 10,
      itemHeight: 10,
    },
    singleAxis: {
      type: "time",
      top: 26,
      bottom: 42,
      left: 16,
      right: 16,
      axisLine: { lineStyle: { color: "rgba(99, 102, 241, 0.25)" } },
      axisLabel: {
        color: "#64748b",
        fontSize: 10,
        fontWeight: 700,
        formatter: (val: number) => {
          const iso = new Date(val).toISOString().slice(0, 10);
          return bucketLabels[iso] || "";
        },
      },
      splitLine: { show: true, lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.12)" } },
    },
    series: [
      {
        type: "themeRiver",
        emphasis: {
          focus: "item",
          itemStyle: {
            shadowBlur: 18,
            shadowColor: "rgba(91, 79, 233, 0.35)",
          },
        },
        label: { show: false },
        data: riverData,
      },
    ],
  };

  return { option, nameToClusterId };
}

/**
 * Build ECharts `heatmap` option with draggable continuous `visualMap` slider
 * for top 7 storylines across `2w Ago`, `1w Ago`, and `Current`.
 */
export function buildVelocityHeatmapOption(
  trends: TrendRecord[],
  selectedTrendId: string | null
): {
  option: EChartsCoreOption;
  rowClusterIds: string[];
} {
  const momentumRank: Record<string, number> = {
    surging: 4,
    building: 3,
    stable: 2,
    fading: 1,
    transient: 0,
  };

  const top = [...(trends || [])]
    .sort((a, b) => {
      const rA = momentumRank[String(a.momentum?.label || "").toLowerCase()] ?? 0;
      const rB = momentumRank[String(b.momentum?.label || "").toLowerCase()] ?? 0;
      if ((rB >= 3 || rA >= 3) && rB !== rA) return rB - rA;
      const sumA = (a.momentum?.vector || []).reduce((s, v) => s + (Number(v) || 0), 0);
      const sumB = (b.momentum?.vector || []).reduce((s, v) => s + (Number(v) || 0), 0);
      return sumB - sumA || (b.distinct_story_count || 0) - (a.distinct_story_count || 0);
    })
    .slice(0, 7);

  // Reverse so top-ranked row appears at the top of the Y-axis
  const ordered = [...top].reverse();
  const rowClusterIds = ordered.map((t) => t.cluster_id);
  const yLabels = ordered.map((t) => {
    const marker = t.cluster_id === selectedTrendId ? "★ " : "";
    return `${marker}${truncateLabel(
      t.representative_title || t.trend_name || t.cluster_id,
      26
    )}`;
  });

  const xLabels = ["2w Ago", "1w Ago", "Current"];
  const heatData: Array<{
    value: [number, number, number];
    clusterId: string;
    title: string;
    momentumLabel: string;
    companies: string[];
  }> = [];

  let maxVal = 1;
  ordered.forEach((t, rowIdx) => {
    const vec =
      Array.isArray(t.momentum?.vector) && t.momentum.vector.length === 3
        ? t.momentum.vector.map((v) => Number(v) || 0)
        : [0, 0, t.distinct_story_count || 0];
    const momentumLabel = momentumDisplayLabel(t.momentum?.label);
    vec.forEach((val, colIdx) => {
      if (val > maxVal) maxVal = val;
      heatData.push({
        value: [colIdx, rowIdx, val],
        clusterId: t.cluster_id,
        title: t.representative_title || t.trend_name || t.cluster_id,
        momentumLabel,
        companies: t.companies_involved || [],
      });
    });
  });

  const option: EChartsCoreOption = {
    animationDuration: 450,
    toolbox: {
      right: 6,
      top: 0,
      feature: {
        saveAsImage: {
          title: "Save PNG",
          name: "prismiq-velocity-heatmap",
          pixelRatio: 2,
        },
      },
      iconStyle: { borderColor: "#64748b" },
    },
    grid: {
      left: 162,
      right: 18,
      top: 24,
      bottom: 68,
    },
    tooltip: {
      position: "top",
      ...GLASS_TOOLTIP_BASE,
      formatter: (params: {
        data?: {
          value: [number, number, number];
          title: string;
          momentumLabel: string;
          companies: string[];
        };
      }) => {
        const d = params?.data;
        if (!d) return "";
        const week = xLabels[d.value[0]] || "";
        const count = d.value[2];
        return `
          <div>
            <div style="font-size:10px;font-weight:800;color:#5b4fe9;text-transform:uppercase;margin-bottom:4px;">
              ${escapeHtml(week)} · ${escapeHtml(d.momentumLabel)}
            </div>
            <div style="font-size:12px;font-weight:700;color:#0f172a;margin-bottom:4px;">
              ${escapeHtml(d.title)}
            </div>
            <div style="font-size:11px;color:#475569;">
              <strong>${count}</strong> stories · ${escapeHtml(d.companies.slice(0, 3).join(", "))}
            </div>
            <div style="margin-top:5px;font-size:10px;font-weight:700;color:#5b4fe9;">Click cell to inspect timeline →</div>
          </div>
        `;
      },
    },
    xAxis: {
      type: "category",
      data: xLabels,
      splitArea: { show: true },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: "#475569", fontWeight: 700, fontSize: 11 },
    },
    yAxis: {
      type: "category",
      data: yLabels,
      splitArea: { show: true },
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: "#0f172a", fontWeight: 600, fontSize: 11 },
    },
    visualMap: {
      min: 0,
      max: maxVal,
      calculable: true,
      orient: "horizontal",
      left: "center",
      bottom: 2,
      itemWidth: 12,
      itemHeight: 150,
      text: ["High Spike", "Quiet"],
      textStyle: { color: "#64748b", fontSize: 10, fontWeight: 600 },
      inRange: {
        color: ["#f1f5f9", "#c7d2fe", "#818cf8", "#5b4fe9", "#10b981"],
      },
    },
    series: [
      {
        name: "Weekly Stories",
        type: "heatmap",
        data: heatData,
        label: {
          show: true,
          fontWeight: "bold",
          fontSize: 11,
          color: "#0f172a",
        },
        itemStyle: {
          borderRadius: 6,
          borderColor: "#ffffff",
          borderWidth: 2,
        },
        emphasis: {
          itemStyle: {
            shadowBlur: 12,
            shadowColor: "rgba(91, 79, 233, 0.4)",
            borderColor: "#0f172a",
            borderWidth: 2,
          },
        },
      },
    ],
  };

  return { option, rowClusterIds };
}

/**
 * Build ECharts `radar` option comparing the selected storyline's channel
 * footprint (`News`, `Research`, `GitHub`, `Hiring`, `Pricing`) vs workspace average.
 */
export function buildSignalRadarOption(
  trends: TrendRecord[],
  selectedTrend: TrendRecord | null
): EChartsCoreOption {
  const list = trends || [];
  const active = selectedTrend || list[0] || null;
  const activeMix = normalizeChannelMix(active?.signal_breakdown);

  const avgMix = { news: 0, research: 0, github: 0, hiring: 0, pricing: 0 };
  if (list.length > 0) {
    for (const t of list) {
      const m = normalizeChannelMix(t.signal_breakdown);
      avgMix.news += m.news;
      avgMix.research += m.research;
      avgMix.github += m.github;
      avgMix.hiring += m.hiring;
      avgMix.pricing += m.pricing;
    }
    avgMix.news = Number((avgMix.news / list.length).toFixed(1));
    avgMix.research = Number((avgMix.research / list.length).toFixed(1));
    avgMix.github = Number((avgMix.github / list.length).toFixed(1));
    avgMix.hiring = Number((avgMix.hiring / list.length).toFixed(1));
    avgMix.pricing = Number((avgMix.pricing / list.length).toFixed(1));
  }

  const maxAxis = (key: keyof typeof activeMix) =>
    Math.max(activeMix[key], avgMix[key], 5);

  const activeName = active
    ? truncateLabel(active.representative_title || active.trend_name, 26)
    : "Selected Storyline";

  return {
    animationDuration: 500,
    toolbox: {
      right: 6,
      top: 0,
      feature: {
        saveAsImage: {
          title: "Save PNG",
          name: "prismiq-signal-radar",
          pixelRatio: 2,
        },
      },
      iconStyle: { borderColor: "#64748b" },
    },
    tooltip: {
      trigger: "item",
      ...GLASS_TOOLTIP_BASE,
    },
    legend: {
      bottom: 2,
      textStyle: { color: "#475569", fontSize: 10, fontWeight: 600 },
    },
    radar: {
      center: ["50%", "48%"],
      radius: "62%",
      indicator: [
        { name: "News", max: maxAxis("news") },
        { name: "Research", max: maxAxis("research") },
        { name: "GitHub", max: maxAxis("github") },
        { name: "Hiring", max: maxAxis("hiring") },
        { name: "Pricing", max: maxAxis("pricing") },
      ],
      axisName: {
        color: "#0f172a",
        fontWeight: 700,
        fontSize: 11,
      },
      splitArea: {
        areaStyle: {
          color: ["rgba(238, 240, 255, 0.55)", "rgba(255, 255, 255, 0.75)"],
        },
      },
      splitLine: { lineStyle: { color: "rgba(99, 102, 241, 0.2)" } },
      axisLine: { lineStyle: { color: "rgba(99, 102, 241, 0.25)" } },
    },
    series: [
      {
        name: "Channel Footprint",
        type: "radar",
        data: [
          {
            value: [
              activeMix.news,
              activeMix.research,
              activeMix.github,
              activeMix.hiring,
              activeMix.pricing,
            ],
            name: activeName,
            symbolSize: 6,
            lineStyle: { color: "#5b4fe9", width: 2.5 },
            itemStyle: { color: "#5b4fe9" },
            areaStyle: { color: "rgba(91, 79, 233, 0.26)" },
          },
          {
            value: [
              avgMix.news,
              avgMix.research,
              avgMix.github,
              avgMix.hiring,
              avgMix.pricing,
            ],
            name: "Workspace Average",
            symbolSize: 5,
            lineStyle: { color: "#10b981", width: 2, type: "dashed" },
            itemStyle: { color: "#10b981" },
            areaStyle: { color: "rgba(16, 185, 129, 0.14)" },
          },
        ],
      },
    ],
  };
}

/**
 * Build horizontal ECharts `bar` option ranking competitors by active storyline exposure.
 * Clicking a bar toggles filtering by that competitor across the Trends cockpit.
 */
export function buildCompetitorBarOption(
  trends: TrendRecord[],
  selectedCompanyFilter: string = "all"
): {
  option: EChartsCoreOption;
  companies: string[];
} {
  const counts: Record<string, number> = {};
  for (const t of trends || []) {
    for (const c of t.companies_involved || []) {
      counts[c] = (counts[c] || 0) + 1;
    }
  }

  const ranked = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 7)
    .reverse();

  const companies = ranked.map(([c]) => c);
  const barColors = ["#5b4fe9", "#10b981", "#0ea5e9", "#f59e0b", "#ec4899", "#8b5cf6", "#14b8a6"];

  const data = ranked.map(([company, value], idx) => {
    const isSelected =
      selectedCompanyFilter !== "all" &&
      company.toLowerCase() === selectedCompanyFilter.toLowerCase();
    const color = barColors[idx % barColors.length];
    return {
      value,
      company,
      itemStyle: {
        color,
        opacity:
          selectedCompanyFilter === "all" || isSelected ? 0.92 : 0.35,
        borderRadius: [0, 8, 8, 0],
        borderColor: isSelected ? "#0f172a" : "transparent",
        borderWidth: isSelected ? 2 : 0,
      },
    };
  });

  const option: EChartsCoreOption = {
    animationDuration: 450,
    toolbox: {
      right: 6,
      top: 0,
      feature: {
        saveAsImage: {
          title: "Save PNG",
          name: "prismiq-competitor-exposure",
          pixelRatio: 2,
        },
      },
      iconStyle: { borderColor: "#64748b" },
    },
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      ...GLASS_TOOLTIP_BASE,
      formatter: (params: unknown) => {
        const list = Array.isArray(params) ? params : [];
        const p = list[0] as { data?: { company?: string; value?: number } } | undefined;
        if (!p?.data) return "";
        return `<div>
          <div style="font-size:12px;font-weight:800;color:#0f172a;">${escapeHtml(p.data.company)}</div>
          <div style="font-size:11px;color:#475569;margin-top:3px;">Active in <strong>${p.data.value}</strong> trend storyline(s)</div>
          <div style="font-size:10px;font-weight:700;color:#5b4fe9;margin-top:4px;">Click bar to filter by rival →</div>
        </div>`;
      },
    },
    grid: {
      left: 112,
      right: 34,
      top: 26,
      bottom: 24,
    },
    xAxis: {
      type: "value",
      minInterval: 1,
      axisLine: { show: false },
      axisLabel: { color: "#64748b", fontSize: 10 },
      splitLine: { lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.12)" } },
    },
    yAxis: {
      type: "category",
      data: companies,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: "#0f172a", fontWeight: 700, fontSize: 11 },
    },
    series: [
      {
        name: "Storylines",
        type: "bar",
        barMaxWidth: 22,
        data,
        label: {
          show: true,
          position: "right",
          color: "#0f172a",
          fontWeight: "bold",
          fontSize: 11,
        },
        emphasis: {
          focus: "self",
        },
      },
    ],
  };

  return { option, companies };
}

const CHANNEL_STYLE_META: Record<string, { label: string; color: string }> = {
  news: { label: "News", color: "#0ea5e9" },
  research: { label: "Research", color: "#8b5cf6" },
  github: { label: "GitHub", color: "#10b981" },
  hiring: { label: "Hiring", color: "#f59e0b" },
  pricing: { label: "Pricing", color: "#ec4899" },
};

function classifySignalChannel(signalType?: string): string {
  const st = String(signalType || "").toLowerCase();
  if (st.includes("git")) return "github";
  if (st.includes("research")) return "research";
  if (st.includes("hir") || st.includes("job")) return "hiring";
  if (st.includes("pric")) return "pricing";
  return "news";
}

function deduplicateChronologyNodes(nodes: TimelineNode[]): TimelineNode[] {
  const seen = new Set<string>();
  const sorted = [...(nodes || [])].sort(
    (a, b) =>
      new Date(a.published_at || 0).getTime() -
      new Date(b.published_at || 0).getTime()
  );
  const out: TimelineNode[] = [];
  for (const n of sorted) {
    const titleKey = String(n.title || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
    const dateKey = String(n.published_at || "").slice(0, 10);
    const compKey = String(n.company || "").trim().toLowerCase();
    const key = `${compKey}::${titleKey}::${dateKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

export interface ChronologySwimlaneResult {
  option: EChartsCoreOption;
  nodes: TimelineNode[];
  companies: string[];
}

/**
 * Build interactive ECharts Time × Company Swimlane scatter timeline for
 * Storyline Chronology, supporting dataZoom pan/zoom, channel color-coding,
 * 1st-Party diamond vs 3rd-Party circle markers, and click-to-open evidence.
 */
export function buildChronologySwimlaneOption(
  trendDetail: TrendDetailRecord | null,
  signalFilter: string = "all"
): ChronologySwimlaneResult {
  if (!trendDetail) {
    return {
      option: {},
      nodes: [],
      companies: [],
    };
  }

  const deduped = deduplicateChronologyNodes(trendDetail.timeline || []).filter(
    (n) =>
      signalFilter === "all" ||
      classifySignalChannel(n.signal_type) === signalFilter.toLowerCase()
  );

  const companySet = new Set<string>(trendDetail.companies_involved || []);
  for (const n of deduped) {
    companySet.add(n.company || "Market");
  }
  const companies = Array.from(companySet).reverse();

  // Group into channel series so the ECharts legend toggles channels natively
  const byChannel: Record<
    string,
    Array<{
      value: [number, string];
      node: TimelineNode;
      symbol: string;
      symbolSize: number;
      itemStyle: Record<string, unknown>;
    }>
  > = {
    news: [],
    research: [],
    github: [],
    hiring: [],
    pricing: [],
  };

  // Slight time jitter (hours) when multiple events share identical day + company so markers remain clickable
  const dayCompanyCount = new Map<string, number>();

  for (const node of deduped) {
    const comp = node.company || "Market";
    const dayStr = String(node.published_at || "").slice(0, 10);
    const baseTs = Date.parse(node.published_at || "") || Date.now();
    const bucketKey = `${comp}::${dayStr}`;
    const idxInBucket = dayCompanyCount.get(bucketKey) || 0;
    dayCompanyCount.set(bucketKey, idxInBucket + 1);
    const ts = baseTs + idxInBucket * 6 * 3600 * 1000;

    const ch = classifySignalChannel(node.signal_type);
    const isFirstParty = node.node_class === "first_party";
    const meta = CHANNEL_STYLE_META[ch] || CHANNEL_STYLE_META.news;

    byChannel[ch].push({
      value: [ts, comp],
      node,
      symbol: isFirstParty ? "diamond" : "circle",
      symbolSize: isFirstParty ? 17 : 14,
      itemStyle: {
        color: meta.color,
        borderColor: isFirstParty ? "#0f172a" : "#ffffff",
        borderWidth: isFirstParty ? 2 : 1.5,
        shadowBlur: 8,
        shadowColor: `${meta.color}66`,
      },
    });
  }

  const series = Object.entries(byChannel)
    .filter(([, points]) => points.length > 0)
    .map(([ch, points]) => {
      const meta = CHANNEL_STYLE_META[ch] || CHANNEL_STYLE_META.news;
      return {
        name: meta.label,
        type: "scatter",
        data: points,
        emphasis: {
          focus: "series",
          scale: 1.35,
        },
      };
    });

  const option: EChartsCoreOption = {
    animationDuration: 450,
    toolbox: {
      right: 8,
      top: 0,
      feature: {
        dataZoom: { yAxisIndex: "none" },
        restore: {},
        saveAsImage: {
          title: "Save PNG",
          name: `prismiq-chronology-${trendDetail.cluster_id}`,
          pixelRatio: 2,
        },
      },
      iconStyle: { borderColor: "#64748b" },
    },
    tooltip: {
      trigger: "item",
      ...GLASS_TOOLTIP_BASE,
      formatter: (params: { data?: { node?: TimelineNode }; seriesName?: string }) => {
        const n = params?.data?.node;
        if (!n) return "";
        const ch = classifySignalChannel(n.signal_type);
        const meta = CHANNEL_STYLE_META[ch] || CHANNEL_STYLE_META.news;
        const party = n.node_class === "first_party" ? "1st Party Announcement ◆" : "3rd Party Coverage ●";
        const dateStr = n.published_at ? n.published_at.slice(0, 10) : "Undated";
        return `
          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px;">
              <span style="padding:2px 8px;border-radius:999px;font-size:10px;font-weight:700;background:${meta.color}18;color:${meta.color};border:1px solid ${meta.color}40;">
                ${escapeHtml(meta.label)} · ${escapeHtml(n.company)}
              </span>
              <span style="font-size:10px;font-weight:700;color:#64748b;">${escapeHtml(dateStr)}</span>
            </div>
            <div style="font-size:12px;font-weight:700;color:#0f172a;line-height:1.35;margin-bottom:5px;">
              ${escapeHtml(n.title)}
            </div>
            <div style="font-size:10px;color:#475569;">${escapeHtml(party)}</div>
            <div style="margin-top:6px;font-size:10px;font-weight:700;color:#5b4fe9;">Click marker to open Evidence Ledger →</div>
          </div>
        `;
      },
    },
    legend: {
      top: 2,
      left: 8,
      textStyle: { color: "#475569", fontSize: 11, fontWeight: 600 },
    },
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: 0,
        filterMode: "none",
      },
      {
        type: "slider",
        xAxisIndex: 0,
        bottom: 6,
        height: 18,
        borderColor: "rgba(99, 102, 241, 0.2)",
        fillerColor: "rgba(91, 79, 233, 0.14)",
        handleStyle: { color: "#5b4fe9" },
        textStyle: { color: "#64748b", fontSize: 10 },
      },
    ],
    grid: {
      left: 120,
      right: 26,
      top: 40,
      bottom: 52,
    },
    xAxis: {
      type: "time",
      axisLine: { lineStyle: { color: "rgba(99, 102, 241, 0.25)" } },
      axisLabel: { color: "#64748b", fontSize: 10, fontWeight: 600 },
      splitLine: { show: true, lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.14)" } },
    },
    yAxis: {
      type: "category",
      data: companies,
      axisLine: { show: false },
      axisTick: { alignWithLabel: true },
      axisLabel: { color: "#0f172a", fontWeight: 700, fontSize: 11 },
      splitArea: {
        show: true,
        areaStyle: {
          color: ["rgba(238, 240, 255, 0.35)", "rgba(255, 255, 255, 0.55)"],
        },
      },
    },
    series,
  };

  return { option, nodes: deduped, companies };
}

/**
 * Build reference-matching Emerging Trends stacked smooth streamgraph
 * with real monthly/weekly signal counts, gradient fills, growth tooltips,
 * and clickable company event callout markers.
 */
export function buildEmergingStreamOption(params: {
  buckets: StreamBucketPoint[];
  themes: ExtractedTheme[];
  callouts: StreamEventCallout[];
  activeThemeId?: string | null;
  reducedMotion?: boolean;
}): EChartsCoreOption {
  const { buckets, themes, callouts, activeThemeId, reducedMotion } = params;
  const xLabels = buckets.map((b) => b.label);

  const areaSeries = themes.map((th) => {
    const isDimmed = Boolean(activeThemeId && activeThemeId !== th.id);
    const data = buckets.map((b) => b.countsByTheme[th.id] || 0);
    return {
      name: th.label,
      type: "line",
      stack: "emerging",
      smooth: 0.46,
      showSymbol: false,
      symbol: "circle",
      symbolSize: 7,
      lineStyle: {
        width: isDimmed ? 1 : 2,
        color: th.color,
        opacity: isDimmed ? 0.35 : 0.92,
      },
      areaStyle: {
        opacity: isDimmed ? 0.22 : 0.72,
        color: {
          type: "linear",
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: `${th.color}cc` },
            { offset: 1, color: `${th.color}33` },
          ],
        },
      },
      emphasis: {
        focus: "series",
      },
      data,
    };
  });

  // Event callout pins placed on top of the stacked curve
  const maxStackedY = Math.max(
    ...buckets.map((b) =>
      Object.values(b.countsByTheme).reduce((s, v) => s + v, 0)
    ),
    10
  );

  const eventMarkerSeries = {
    name: "Market Events",
    type: "scatter",
    symbol: "circle",
    symbolSize: 11,
    z: 10,
    itemStyle: {
      color: "#ffffff",
      borderColor: "#5b4fe9",
      borderWidth: 2.5,
      shadowBlur: 8,
      shadowColor: "rgba(91, 79, 233, 0.35)",
    },
    label: {
      show: true,
      position: "top",
      distance: 10,
      formatter: (p: { data?: { callout?: StreamEventCallout } }) => {
        const c = p?.data?.callout;
        if (!c) return "";
        return `{comp|${c.company}}\n{ttl|${truncateLabel(c.title, 22)}}`;
      },
      rich: {
        comp: {
          color: "#0f172a",
          fontWeight: "bold",
          fontSize: 10,
          lineHeight: 13,
          align: "left",
        },
        ttl: {
          color: "#475569",
          fontWeight: 500,
          fontSize: 9.5,
          lineHeight: 12,
          align: "left",
        },
      },
      backgroundColor: "rgba(255,255,255,0.88)",
      borderColor: "rgba(99, 102, 241, 0.2)",
      borderWidth: 1,
      borderRadius: 8,
      padding: [4, 7],
    },
    markLine: {
      silent: true,
      symbol: ["none", "none"],
      lineStyle: {
        type: "dashed",
        color: "rgba(91, 79, 233, 0.4)",
        width: 1.2,
      },
      label: { show: false },
      data: callouts.map((c) => ({ xAxis: c.bucketLabel })),
    },
    data: callouts.map((c, idx) => {
      const isRightSide = c.bucketIndex >= Math.max(1, buckets.length - 2);
      const isLeftEdge = c.bucketIndex === 0;
      return {
        value: [c.bucketLabel, Math.round(c.yValue + maxStackedY * (0.08 + idx * 0.05))],
        callout: c,
        label: {
          position: "top",
          align: isRightSide ? "right" : isLeftEdge ? "left" : "center",
        },
      };
    }),
  };

  return {
    animation: !reducedMotion,
    animationDuration: 650,
    animationEasing: "cubicOut",
    grid: {
      left: 44,
      right: 36,
      top: 64,
      bottom: 26,
    },
    tooltip: {
      trigger: "axis",
      axisPointer: {
        type: "line",
        lineStyle: { color: "rgba(91, 79, 233, 0.35)", type: "dashed" },
      },
      ...GLASS_TOOLTIP_BASE,
      formatter: (paramsList: unknown) => {
        const list = Array.isArray(paramsList) ? paramsList : [];
        if (list.length === 0) return "";
        const first = list[0] as { axisValueLabel?: string };
        const header = first.axisValueLabel || "";
        const themeRows = list
          .filter((item) => (item as { seriesName?: string }).seriesName !== "Market Events")
          .map((item) => {
            const p = item as { seriesName?: string; value?: number; color?: string };
            const th = themes.find((t) => t.label === p.seriesName);
            const g = th?.growthPct;
            const growthBadge =
              g === null || g === undefined
                ? ""
                : `<span style="margin-left:6px;font-size:10px;font-weight:700;color:${
                    g >= 0 ? "#059669" : "#d97706"
                  };">${g >= 0 ? "+" : ""}${g}%</span>`;
            return `<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px;font-size:11px;">
              <span style="display:inline-flex;align-items:center;gap:6px;color:#334155;">
                <span style="width:8px;height:8px;border-radius:999px;background:${escapeHtml(
                  th?.color || p.color || "#6366f1"
                )};"></span>
                ${escapeHtml(p.seriesName || "")}
              </span>
              <span><strong style="color:#0f172a;">${Number(p.value) || 0}</strong>${growthBadge}</span>
            </div>`;
          })
          .join("");
        const eventItem = list.find(
          (item) => (item as { seriesName?: string }).seriesName === "Market Events"
        ) as { data?: { callout?: StreamEventCallout } } | undefined;
        const eventHtml = eventItem?.data?.callout
          ? `<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(99,102,241,0.16);font-size:10.5px;color:#5b4fe9;font-weight:700;">
              ★ ${escapeHtml(eventItem.data.callout.company)}: ${escapeHtml(
              truncateLabel(eventItem.data.callout.title, 48)
            )}
            </div>`
          : "";
        return `<div><div style="font-size:11px;font-weight:800;color:#0f172a;margin-bottom:4px;">${escapeHtml(
          header
        )} Signal Volume</div>${themeRows}${eventHtml}</div>`;
      },
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: xLabels,
      axisLine: { lineStyle: { color: "rgba(99, 102, 241, 0.2)" } },
      axisTick: { show: false },
      axisLabel: { color: "#64748b", fontSize: 11, fontWeight: 600 },
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      axisLine: { show: false },
      axisLabel: { color: "#94a3b8", fontSize: 10 },
      splitLine: { lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.1)" } },
    },
    series: [...areaSeries, ...(callouts.length > 0 ? [eventMarkerSeries] : [])],
  };
}

/**
 * Build reference-matching Strategic Trend Bubble Matrix:
 * X = Competitor participation (1..5+), Y = Signal velocity (Low/Med/High),
 * Size = Total signal volume, Color = Surging / Building / Fading / Transient.
 */
export function buildReferenceBubbleOption(params: {
  trends: TrendRecord[];
  selectedTrendId: string | null;
  momentumFilter?: string;
  reducedMotion?: boolean;
}): EChartsCoreOption {
  const { trends, selectedTrendId, momentumFilter = "all", reducedMotion } = params;
  const filtered = (trends || [])
    .filter(
      (t) =>
        momentumFilter === "all" ||
        String(t.momentum?.label || "").toLowerCase() === momentumFilter
    )
    .slice(0, 18);

  const maxVel = Math.max(
    ...filtered.map((t) => {
      const vec = t.momentum?.vector || [];
      return Math.max(
        vec.reduce((s, v) => s + (Number(v) || 0), 0),
        t.distinct_story_count || 1
      );
    }),
    6
  );
  const maxVolume = Math.max(
    ...filtered.map((t) => t.raw_event_count || t.distinct_story_count || 1),
    5
  );

  const refColors: Record<string, string> = {
    surging: "#34d399", // Emerald Mint
    building: "#6366f1", // Indigo Violet
    fading: "#fbbf24", // Warm Amber
    stable: "#38bdf8", // Sky Blue
    transient: "#94a3b8", // Slate
  };

  const bucketSeen = new Map<string, number>();
  const pulsingData: BubbleDatum[] = [];
  const calmData: BubbleDatum[] = [];

  // Identify top 5 by volume so their clean text labels show like the reference image
  const topIds = new Set(
    [...filtered]
      .sort(
        (a, b) =>
          (b.raw_event_count || b.distinct_story_count || 0) -
          (a.raw_event_count || a.distinct_story_count || 0)
      )
      .slice(0, 5)
      .map((t) => t.cluster_id)
  );

  // First pass: position all bubbles, then compute non-overlapping label visibility across BOTH series
  const allPositioned: Array<{
    t: TrendRecord;
    xPos: number;
    yPos: number;
    volume: number;
    mKey: string;
    isSelected: boolean;
    vec: number[];
  }> = [];

  for (const t of filtered) {
    const breadth = Math.min(5, Math.max(t.companies_involved?.length || 1, 1));
    const vec = t.momentum?.vector || [0, 0, t.distinct_story_count || 1];
    const velRaw = Math.max(
      vec.reduce((s, v) => s + (Number(v) || 0), 0),
      t.distinct_story_count || 1
    );
    const velScore = Math.max(12, Math.min(90, Math.round((velRaw / maxVel) * 80) + 10));
    const volume = Math.max(t.raw_event_count || t.distinct_story_count || 1, 1);

    const bKey = `${breadth}:${Math.round(velScore / 15)}`;
    const seenIdx = bucketSeen.get(bKey) || 0;
    bucketSeen.set(bKey, seenIdx + 1);
    const angle = (seenIdx * 2.39996) % (Math.PI * 2);
    const spreadX = seenIdx === 0 ? 0 : Math.min(0.35, 0.14 + seenIdx * 0.05);
    const spreadY = seenIdx === 0 ? 0 : Math.min(12, 5 + seenIdx * 2.5);

    const xPos = Number(
      Math.max(0.75, Math.min(4.85, breadth + Math.cos(angle) * spreadX)).toFixed(2)
    );
    const yPos = Number(
      Math.max(12, Math.min(90, velScore + Math.sin(angle) * spreadY)).toFixed(1)
    );

    allPositioned.push({
      t,
      xPos,
      yPos,
      volume,
      mKey: String(t.momentum?.label || "transient").toLowerCase(),
      isSelected: t.cluster_id === selectedTrendId,
      vec,
    });
  }

  // Reserve non-overlapping label slots (selected bubble first, then top volume)
  const labelOrder = [...allPositioned].sort((a, b) => {
    if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
    return b.volume - a.volume;
  });
  const labeledCoords: Array<{ x: number; y: number }> = [];
  const labelVisibleIds = new Set<string>();

  for (const item of labelOrder) {
    if (!item.isSelected && !topIds.has(item.t.cluster_id)) continue;
    const collides = labeledCoords.some(
      (pt) => Math.abs(pt.x - item.xPos) < 0.9 && Math.abs(pt.y - item.yPos) < 16
    );
    if (!collides || item.isSelected) {
      labelVisibleIds.add(item.t.cluster_id);
      labeledCoords.push({ x: item.xPos, y: item.yPos });
    }
  }

  for (const { t, xPos, yPos, volume, mKey, isSelected, vec } of allPositioned) {
    const color = refColors[mKey] || refColors.transient;
    const showLabel = labelVisibleIds.has(t.cluster_id);

    const datum: BubbleDatum & { label?: Record<string, unknown> } = {
      value: [xPos, yPos, volume],
      clusterId: t.cluster_id,
      title: t.representative_title || t.trend_name || t.cluster_id,
      category: t.primary_category || "Market Trend",
      momentumKey: mKey,
      momentumLabel: momentumDisplayLabel(mKey),
      companies: t.companies_involved || [],
      storyCount: t.distinct_story_count || volume,
      relevancePct: Math.round((t.relevance_score || 0.5) * 100),
      vector: [Number(vec[0]) || 0, Number(vec[1]) || 0, Number(vec[2]) || 0],
      isSelected,
      itemStyle: {
        color,
        opacity: isSelected ? 0.96 : 0.78,
        borderColor: isSelected ? "#0f172a" : "#ffffff",
        borderWidth: isSelected ? 2.5 : 1.5,
        shadowBlur: isSelected ? 18 : 10,
        shadowColor: `${color}88`,
      },
      label: {
        show: showLabel,
        position: xPos > 3.6 ? "left" : "right",
        distance: 6,
        formatter: () => truncateLabel(t.trend_name || t.representative_title, 22),
        color: "#0f172a",
        fontWeight: isSelected ? 800 : 700,
        fontSize: 10.5,
        backgroundColor: "rgba(255,255,255,0.88)",
        padding: [2, 5],
        borderRadius: 6,
      },
    };

    if (isSelected || mKey === "surging" || mKey === "building") {
      pulsingData.push(datum);
    } else {
      calmData.push(datum);
    }
  }

  const sizeFn = (val: number[]) => {
    const vol = Number(val?.[2] ?? 1);
    return Math.round(18 + (vol / maxVolume) * 24);
  };

  return {
    animation: !reducedMotion,
    animationDuration: 550,
    animationEasing: "cubicOut",
    grid: {
      left: 46,
      right: 24,
      top: 18,
      bottom: 34,
    },
    tooltip: {
      trigger: "item",
      ...GLASS_TOOLTIP_BASE,
      formatter: (p: { data?: BubbleDatum }) => {
        const d = p?.data;
        if (!d) return "";
        const c = refColors[d.momentumKey] || "#6366f1";
        return `<div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
            <span style="padding:2px 8px;border-radius:999px;font-size:10px;font-weight:700;background:${c}22;color:${c};">
              ${escapeHtml(d.momentumLabel)}
            </span>
            <span style="font-size:10px;font-weight:700;color:#64748b;">${d.companies.length} rival(s)</span>
          </div>
          <div style="font-size:12px;font-weight:700;color:#0f172a;margin-bottom:4px;">${escapeHtml(
            d.title
          )}</div>
          <div style="font-size:11px;color:#475569;">
            <strong>${d.value[2]}</strong> signals · Velocity <code>[${d.vector.join("·")}]</code>
          </div>
          <div style="margin-top:4px;font-size:10px;font-weight:700;color:#5b4fe9;">Click to expand storyline →</div>
        </div>`;
      },
    },
    xAxis: {
      type: "value",
      name: "Competitor participation",
      nameLocation: "middle",
      nameGap: 20,
      nameTextStyle: { color: "#475569", fontSize: 10.5, fontWeight: 700 },
      min: 0,
      max: 5.4,
      interval: 1,
      axisLine: { lineStyle: { color: "rgba(99, 102, 241, 0.2)" } },
      axisLabel: {
        color: "#64748b",
        fontSize: 10,
        formatter: (v: number) => (v === 5 ? "5+" : v >= 1 && v <= 4 ? String(v) : ""),
      },
      splitLine: { lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.1)" } },
    },
    yAxis: {
      type: "value",
      name: "Signal velocity",
      nameLocation: "middle",
      nameGap: 34,
      nameTextStyle: { color: "#475569", fontSize: 10.5, fontWeight: 700 },
      min: 0,
      max: 100,
      interval: 25,
      axisLine: { lineStyle: { color: "rgba(99, 102, 241, 0.2)" } },
      axisLabel: {
        color: "#64748b",
        fontSize: 10,
        formatter: (v: number) =>
          v === 25 ? "Low" : v === 50 ? "Med" : v === 75 ? "High" : "",
      },
      splitLine: { lineStyle: { type: "dashed", color: "rgba(99, 102, 241, 0.1)" } },
    },
    series: [
      {
        name: "Surging / Building",
        type: "effectScatter",
        rippleEffect: { brushType: "stroke", scale: reducedMotion ? 1 : 2.6, period: 3.6 },
        symbolSize: sizeFn,
        data: pulsingData,
        labelLayout: { hideOverlap: true },
        emphasis: { focus: "series", scale: 1.2 },
      },
      {
        name: "Fading / Transient",
        type: "scatter",
        symbolSize: sizeFn,
        data: calmData,
        labelLayout: { hideOverlap: true },
        emphasis: { focus: "series", scale: 1.2 },
      },
    ],
  };
}
