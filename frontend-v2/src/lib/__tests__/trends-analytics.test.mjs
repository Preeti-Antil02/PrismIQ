import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  filterEventsByWindow,
  filterTrendsByCompany,
  extractWorkspaceThemes,
  buildEmergingTrendsSeries,
  buildMomentumLeaders,
  buildCompanyThemeMatrix,
  buildSignificantMarketEvents,
  computeVectorGrowthPct,
  dedupeCompanyNames,
} from "../trends-analytics.ts";

const SAMPLE_TRENDS = [
  {
    cluster_id: "c1",
    trend_name: "Agentic Workflows",
    representative_title: "Agentic Workflows Surge Across Enterprise",
    cluster_type: "cross_company_trend",
    primary_category: "Technology",
    momentum: { label: "surging", vector: [2, 6, 12] },
    distinct_story_count: 14,
    raw_event_count: 24,
    companies_involved: ["CompA", "CompB", "CompC"],
    relevance_score: 0.9,
  },
  {
    cluster_id: "c2",
    trend_name: "Safety Governance",
    representative_title: "AI Safety and Policy Governance",
    cluster_type: "cross_company_trend",
    primary_category: "Technology",
    momentum: { label: "building", vector: [1, 3, 6] },
    distinct_story_count: 8,
    raw_event_count: 15,
    companies_involved: ["CompA", "CompB"],
    relevance_score: 0.8,
  },
  {
    cluster_id: "c3",
    trend_name: "Model Launch",
    representative_title: "Next-Gen Foundation Model Releases",
    cluster_type: "single_company_storyline",
    primary_category: "Technology",
    momentum: { label: "fading", vector: [9, 3, 0] },
    distinct_story_count: 5,
    raw_event_count: 7,
    companies_involved: ["CompC"],
    relevance_score: 0.55,
  },
];

const SAMPLE_EVENTS = [
  {
    event_id: "ev1",
    company_name: "CompA",
    title: "CompA launches Agentic Workflows SDK",
    event_summary: "New autonomous agent workflow orchestration platform.",
    corroboration_count: 5,
    contributing_sources: ["news", "github"],
    published_at: "2026-08-15T10:00:00Z",
    url: "https://example.com/1",
    raw_excerpt: "Excerpt 1",
    fact_confidence: "High",
    confidence: "High",
    tier: "Must-Know",
  },
  {
    event_id: "ev2",
    company_name: "CompA",
    title: "CompA announces safety governance framework",
    event_summary: "Enterprise safety and compliance policy controls.",
    corroboration_count: 8,
    contributing_sources: ["news"],
    published_at: "2026-10-12T10:00:00Z",
    url: "https://example.com/2",
    raw_excerpt: "Excerpt 2",
    fact_confidence: "High",
    confidence: "High",
    tier: "Must-Know",
  },
  {
    event_id: "ev3",
    company_name: "CompB",
    title: "CompB ships coding agent API",
    event_summary: "Faster developer workflow and code automation.",
    corroboration_count: 4,
    contributing_sources: ["research"],
    published_at: "2026-09-10T10:00:00Z",
    url: "https://example.com/3",
    raw_excerpt: "Excerpt 3",
    fact_confidence: "High",
    confidence: "High",
    tier: "Should-Know",
  },
  {
    event_id: "ev4",
    company_name: "CompC",
    title: "CompC unveils new foundation model release",
    event_summary: "Multimodal model benchmark update.",
    corroboration_count: 2,
    contributing_sources: ["news"],
    published_at: "2026-11-05T10:00:00Z",
    url: "https://example.com/4",
    raw_excerpt: "Excerpt 4",
    fact_confidence: "Medium",
    confidence: "Medium",
    tier: "Should-Know",
  },
];

describe("filterEventsByWindow & filterTrendsByCompany", () => {
  it("filters events by date window and company without mutating input", () => {
    const anchor = Date.parse("2026-11-20T00:00:00Z");
    const last30 = filterEventsByWindow(SAMPLE_EVENTS, "1m", "all", anchor);
    assert.deepEqual(
      last30.map((e) => e.event_id),
      ["ev4"]
    );

    const compAOnly = filterEventsByWindow(SAMPLE_EVENTS, "6m", "CompA", anchor);
    assert.deepEqual(
      compAOnly.map((e) => e.event_id),
      ["ev1", "ev2"]
    );

    const trendsB = filterTrendsByCompany(SAMPLE_TRENDS, "CompB");
    assert.deepEqual(
      trendsB.map((t) => t.cluster_id),
      ["c1", "c2"]
    );
  });
});

describe("extractWorkspaceThemes & buildEmergingTrendsSeries", () => {
  it("classifies signals into clean domain-agnostic themes and buckets monthly events", () => {
    const themes = extractWorkspaceThemes(SAMPLE_TRENDS, SAMPLE_EVENTS);
    assert.ok(themes.length >= 3);
    const labels = themes.map((t) => t.label);
    assert.ok(labels.includes("Agents & Dev Tools"));
    assert.ok(labels.includes("Safety & Governance"));

    const series = buildEmergingTrendsSeries(SAMPLE_EVENTS, themes, "6m");
    assert.deepEqual(
      series.buckets.map((b) => b.label),
      ["Aug", "Sep", "Oct", "Nov"]
    );
    assert.ok(series.callouts.length >= 2);
  });
});

describe("buildMomentumLeaders & buildCompanyThemeMatrix", () => {
  it("ranks companies by real signal counts, enforces companyFilter, and builds matching heatmap cells", () => {
    const leaders = buildMomentumLeaders(SAMPLE_EVENTS, SAMPLE_TRENDS);
    assert.equal(leaders[0].company, "CompA");
    assert.equal(leaders[0].totalSignals, 13);

    // Filtering to CompB must NEVER leak CompA from cross-company trends
    const filteredLeaders = buildMomentumLeaders(
      SAMPLE_EVENTS.filter((e) => e.company_name === "CompB"),
      SAMPLE_TRENDS,
      [],
      "CompB"
    );
    assert.deepEqual(
      filteredLeaders.map((l) => l.company),
      ["CompB"]
    );

    // Case-variant company names ("Meesho" + "meesho") merge cleanly without duplicates
    assert.deepEqual(
      dedupeCompanyNames(["meesho", "Meesho", "flipkart", "Flipkart"]),
      ["Flipkart", "Meesho"]
    );
    const mergedCaseEvents = [
      { ...SAMPLE_EVENTS[0], event_id: "m1", company_name: "Meesho", corroboration_count: 5 },
      { ...SAMPLE_EVENTS[1], event_id: "m2", company_name: "meesho", corroboration_count: 4 },
    ];
    const mergedLeaders = buildMomentumLeaders(mergedCaseEvents, [], [], "Meesho");
    assert.deepEqual(
      mergedLeaders.map((l) => [l.company, l.totalSignals]),
      [["Meesho", 9]]
    );

    const themes = extractWorkspaceThemes(SAMPLE_TRENDS, SAMPLE_EVENTS);
    const matrix = buildCompanyThemeMatrix(SAMPLE_EVENTS, themes, leaders);
    assert.equal(matrix.rows.length, 3);
    const rowA = matrix.rows[0];
    const safetyCell = rowA.cells.find((c) => c.themeId === "topic:safety_governance");
    assert.equal(safetyCell?.count, 8);
    assert.equal(safetyCell?.events.length, 1);

    // Substring false-positive guard: "coverage"/"storage" must NOT match "rag" -> Agents & Dev Tools
    const commerceThemes = extractWorkspaceThemes(
      [],
      [
        {
          ...SAMPLE_EVENTS[0],
          event_id: "r1",
          company_name: "Amazon India",
          title: "Amazon Bazaar expands into 12 regional languages to capture rural shoppers",
          event_summary: "Broader vernacular marketplace coverage and delivery rollout.",
          contributing_sources: ["news"],
        },
      ]
    );
    assert.ok(!commerceThemes.some((th) => th.id === "topic:agents_dev"));
  });
});

describe("buildSignificantMarketEvents & computeVectorGrowthPct", () => {
  it("orders chronological market milestones, enforces non-overlapping spacing, and fixes fading delta math", () => {
    const { milestones, axisLabels } = buildSignificantMarketEvents(SAMPLE_EVENTS);
    assert.equal(milestones.length, 4);
    assert.ok(milestones[0].dateIso <= milestones[1].dateIso);
    assert.ok(milestones[1].dateIso <= milestones[2].dateIso);
    for (let i = 1; i < milestones.length; i++) {
      assert.ok(milestones[i].positionPct - milestones[i - 1].positionPct >= 24);
    }
    assert.deepEqual(axisLabels, ["Aug 15", "Sep 10", "Oct 12", "Nov 5"]);

    // Surging [2, 6, 12] compares w0 (12) vs w1 (6) => +100%
    assert.equal(computeVectorGrowthPct([2, 6, 12]), 100);
    // Fading [4, 27, 0] MUST return -100% (never +575%!)
    assert.equal(computeVectorGrowthPct([4, 27, 0]), -100);
    // Early [0, 0, 4] returns null (no baseline in prior week)
    assert.equal(computeVectorGrowthPct([0, 0, 4]), null);
  });
});
