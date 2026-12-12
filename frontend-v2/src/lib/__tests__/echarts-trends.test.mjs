import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  escapeHtml,
  buildBubbleMatrixOption,
  buildThemeRiverOption,
  buildVelocityHeatmapOption,
  buildSignalRadarOption,
  buildCompetitorBarOption,
  buildChronologySwimlaneOption,
  buildEmergingStreamOption,
  buildReferenceBubbleOption,
} from "../echarts-trends.ts";

const SAMPLE_TRENDS = [
  {
    cluster_id: "c_surge",
    trend_name: "AI Agents",
    representative_title: "Rivals Launch Autonomous Coding Agents",
    cluster_type: "cross_company_trend",
    primary_category: "Product & Platform",
    momentum: { label: "surging", vector: [2, 8, 16] },
    distinct_story_count: 26,
    raw_event_count: 42,
    companies_involved: ["Alpha", "Beta", "Gamma"],
    signal_breakdown: { news: 20, research: 4, github: 8, hiring: 6, pricing: 4 },
    relevance_score: 0.92,
  },
  {
    cluster_id: "c_fade",
    trend_name: "Legacy Pricing",
    representative_title: "Seat Tier Adjustments",
    cluster_type: "single_company_storyline",
    primary_category: "Pricing",
    momentum: { label: "fading", vector: [12, 4, 0] },
    distinct_story_count: 10,
    raw_event_count: 14,
    companies_involved: ["Alpha"],
    signal_breakdown: { news: 10, pricing: 4 },
    relevance_score: 0.6,
  },
  {
    cluster_id: "c_build",
    trend_name: "Science AI",
    representative_title: "Research Lab Partnerships Expand",
    cluster_type: "single_company_storyline",
    primary_category: "Partnerships",
    momentum: { label: "building", vector: [0, 3, 7] },
    distinct_story_count: 10,
    raw_event_count: 12,
    companies_involved: ["Beta"],
    signal_breakdown: { news: 8, research: 4 },
    relevance_score: 0.75,
  },
];

describe("escapeHtml", () => {
  it("escapes HTML special characters safely", () => {
    assert.equal(
      escapeHtml(`<script>alert("x&'y")</script>`),
      "&lt;script&gt;alert(&quot;x&amp;&#39;y&quot;)&lt;/script&gt;"
    );
  });
});

describe("buildBubbleMatrixOption", () => {
  it("creates effectScatter for surging/building/selected and scatter for others", () => {
    const opt = buildBubbleMatrixOption(SAMPLE_TRENDS, "c_fade", "all");
    const series = opt.series;
    assert.ok(Array.isArray(series));
    assert.equal(series[0].type, "effectScatter");
    // c_surge (surging), c_build (building), AND c_fade (selected) should be in effectScatter
    assert.equal(series[0].data.length, 3);
    assert.ok(opt.toolbox?.feature?.saveAsImage);
  });

  it("filters bubbles by momentumFilter dynamically", () => {
    const opt = buildBubbleMatrixOption(SAMPLE_TRENDS, null, "surging");
    const series = opt.series;
    assert.equal(series[0].data.length, 1);
    assert.equal(series[0].data[0].clusterId, "c_surge");
  });
});

describe("buildThemeRiverOption", () => {
  it("builds 3-week river tuples and cluster map", () => {
    const { option, nameToClusterId } = buildThemeRiverOption(SAMPLE_TRENDS);
    const riverSeries = option.series[0];
    assert.equal(riverSeries.type, "themeRiver");
    assert.equal(riverSeries.data.length, SAMPLE_TRENDS.length * 3);
    assert.equal(Object.keys(nameToClusterId).length, 3);
    assert.ok(Object.values(nameToClusterId).includes("c_surge"));
  });
});

describe("buildVelocityHeatmapOption", () => {
  it("prioritizes surging/building rows and builds draggable visualMap", () => {
    const { option, rowClusterIds } = buildVelocityHeatmapOption(SAMPLE_TRENDS, "c_surge");
    assert.equal(option.visualMap.calculable, true);
    assert.equal(option.visualMap.max, 16);
    assert.equal(rowClusterIds.length, 3);
    // Ordered reversed for ECharts Y-axis, so highest-ranked (c_surge) is last index (top row)
    assert.equal(rowClusterIds[rowClusterIds.length - 1], "c_surge");
    assert.equal(option.series[0].type, "heatmap");
    assert.equal(option.series[0].data.length, 9);
  });
});

describe("buildSignalRadarOption", () => {
  it("compares selected storyline channel footprint against workspace average", () => {
    const opt = buildSignalRadarOption(SAMPLE_TRENDS, SAMPLE_TRENDS[0]);
    const radarSeries = opt.series[0];
    assert.equal(radarSeries.type, "radar");
    assert.equal(radarSeries.data.length, 2);
    // c_surge breakdown: [news=20, research=4, github=8, hiring=6, pricing=4]
    assert.deepEqual(radarSeries.data[0].value, [20, 4, 8, 6, 4]);
    assert.equal(radarSeries.data[1].name, "Workspace Average");
    // Workspace average news: (20+10+8)/3 = 12.7
    assert.equal(radarSeries.data[1].value[0], 12.7);
  });
});

describe("buildCompetitorBarOption", () => {
  it("ranks competitors by storyline count and applies selection styling", () => {
    const { option, companies } = buildCompetitorBarOption(SAMPLE_TRENDS, "Alpha");
    // Alpha appears in 2 storylines, Beta in 2, Gamma in 1 (reversed so highest is at top of Y-axis)
    assert.equal(companies.length, 3);
    assert.ok(companies.includes("Alpha"));
    const barSeries = option.series[0];
    assert.equal(barSeries.type, "bar");
    const alphaItem = barSeries.data.find((d) => d.company === "Alpha");
    const betaItem = barSeries.data.find((d) => d.company === "Beta");
    assert.equal(alphaItem.itemStyle.opacity, 0.92);
    assert.equal(betaItem.itemStyle.opacity, 0.35);
  });
});

describe("buildChronologySwimlaneOption", () => {
  it("deduplicates nodes, maps 1st-party diamonds vs 3rd-party circles, and supports channel filter", () => {
    const detail = {
      ...SAMPLE_TRENDS[0],
      timeline: [
        {
          event_id: "e1",
          company: "Alpha",
          title: "Alpha Releases Agent SDK",
          source_url: "https://example.com/1",
          signal_type: "github",
          node_class: "first_party",
          published_at: "2026-10-05T10:00:00Z",
        },
        {
          event_id: "e1-dup",
          company: "Alpha",
          title: "alpha releases   agent sdk",
          source_url: "https://example.com/1-dup",
          signal_type: "github",
          node_class: "first_party",
          published_at: "2026-10-05T15:00:00Z",
        },
        {
          event_id: "e2",
          company: "Beta",
          title: "Coverage of Beta AI Move",
          source_url: "https://example.com/2",
          signal_type: "news",
          node_class: "third_party",
          published_at: "2026-10-08T09:00:00Z",
        },
      ],
      audited_absences: [],
      lineage: [],
    };

    const res = buildChronologySwimlaneOption(detail, "all");
    assert.equal(res.nodes.length, 2);
    assert.equal(res.option.xAxis.type, "time");
    assert.equal(res.option.yAxis.type, "category");
    const ghSeries = res.option.series.find((s) => s.name === "GitHub");
    const newsSeries = res.option.series.find((s) => s.name === "News");
    assert.equal(ghSeries.data[0].symbol, "diamond");
    assert.equal(newsSeries.data[0].symbol, "circle");

    const filtered = buildChronologySwimlaneOption(detail, "github");
    assert.equal(filtered.nodes.length, 1);
    assert.equal(filtered.option.series.length, 1);
  });
});

describe("buildEmergingStreamOption & buildReferenceBubbleOption", () => {
  it("builds stacked streamgraph with event callouts and reference bubble matrix", () => {
    const streamOpt = buildEmergingStreamOption({
      buckets: [
        { bucketKey: "2026-08", label: "Aug", countsByTheme: { c1: 5 } },
        { bucketKey: "2026-09", label: "Sep", countsByTheme: { c1: 9 } },
      ],
      themes: [
        {
          id: "c1",
          label: "AI Agents",
          keywords: ["agents"],
          totalSignals: 14,
          growthPct: 80,
          color: "#6366f1",
        },
      ],
      callouts: [],
      reducedMotion: false,
    });
    assert.equal(streamOpt.series[0].type, "line");
    assert.equal(streamOpt.series[0].stack, "emerging");
    assert.equal(streamOpt.xAxis.data.length, 2);

    const bubbleOpt = buildReferenceBubbleOption({
      trends: SAMPLE_TRENDS,
      selectedTrendId: "c_surge",
      momentumFilter: "all",
      reducedMotion: true,
    });
    assert.equal(bubbleOpt.animation, false);
    assert.equal(bubbleOpt.series[0].type, "effectScatter");
    assert.equal(bubbleOpt.series[1].type, "scatter");
    assert.equal(bubbleOpt.xAxis.name, "Competitor participation");
    assert.equal(bubbleOpt.yAxis.name, "Signal velocity");
  });
});
