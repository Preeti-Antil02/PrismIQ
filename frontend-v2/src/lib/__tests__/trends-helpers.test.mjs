import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  deduplicateTimelineNodes,
  buildOverviewPatterns,
  buildVelocitySparkline,
  buildTrendBubblePoints,
  buildVelocityHeatmapRows,
  pickTopBreakoutTrend,
  getMomentumTheme,
} from "../trends-helpers.ts";

describe("deduplicateTimelineNodes", () => {
  it("deduplicates identical title+date nodes and sorts chronologically", () => {
    const nodes = [
      {
        event_id: "e2",
        company: "Anthropic",
        title: "OpenAI and Anthropic Rehearse AI Safety",
        source_url: "https://example.com/2",
        signal_type: "news",
        node_class: "third_party",
        published_at: "2026-10-09T12:00:00Z",
      },
      {
        event_id: "e1",
        company: "Anthropic",
        title: "Earlier Model Launch",
        source_url: "https://example.com/1",
        signal_type: "news",
        node_class: "first_party",
        published_at: "2026-10-02T08:00:00Z",
      },
      {
        event_id: "e3",
        company: "Anthropic",
        title: "  openai and   anthropic rehearse ai safety ",
        source_url: "https://example.com/dup",
        signal_type: "news",
        node_class: "third_party",
        published_at: "2026-10-09T18:30:00Z",
      },
    ];

    const result = deduplicateTimelineNodes(nodes);
    assert.equal(result.length, 2);
    assert.equal(result[0].event_id, "e1");
    assert.equal(result[1].event_id, "e2");
  });

  it("keeps same-title events if published on different dates", () => {
    const nodes = [
      {
        event_id: "a",
        company: "OpenAI",
        title: "Pricing update",
        source_url: "https://example.com/a",
        signal_type: "pricing",
        node_class: "first_party",
        published_at: "2026-10-01T00:00:00Z",
      },
      {
        event_id: "b",
        company: "OpenAI",
        title: "Pricing update",
        source_url: "https://example.com/b",
        signal_type: "pricing",
        node_class: "first_party",
        published_at: "2026-10-15T00:00:00Z",
      },
    ];

    const result = deduplicateTimelineNodes(nodes);
    assert.equal(result.length, 2);
  });
});

describe("buildOverviewPatterns", () => {
  it("maps up to 5 live TrendRecord items with velocity vectors and cluster_id", () => {
    const trends = Array.from({ length: 7 }, (_, i) => ({
      cluster_id: `cluster_0${i}`,
      trend_name: `Trend ${i}`,
      representative_title: `Storyline ${i}`,
      cluster_type: "cross_company_trend",
      primary_category: "Product & Platform",
      momentum: { label: "building", vector: [2, 5, 8] },
      distinct_story_count: 10 + i,
      raw_event_count: 20 + i,
      companies_involved: ["CompA", "CompB"],
      relevance_score: 0.9,
    }));

    const patterns = buildOverviewPatterns(trends, []);
    assert.equal(patterns.length, 5);
    assert.equal(patterns[0].cluster_id, "cluster_00");
    assert.equal(patterns[0].tag, "Product & Platform");
    assert.deepEqual(patterns[0].velocityVector, [2, 5, 8]);
    assert.equal(patterns[0].momentumLabel, "building");
    assert.match(patterns[0].description, /CompA, CompB/);
  });

  it("falls back to OverviewStrategicPattern[] when trends is empty", () => {
    const fallback = [
      {
        id: "pat-1",
        tag: "Market Shift",
        tag_color: "purple",
        title: "Fallback Pattern",
        companies: ["Alpha", "Beta"],
        companies_text: "Alpha, Beta",
        related_events_count: 12,
        competitors_count: 2,
        description: "Fallback description",
        visual_type: "trend_blocks",
      },
    ];

    const patterns = buildOverviewPatterns([], fallback);
    assert.equal(patterns.length, 1);
    assert.equal(patterns[0].cluster_id, null);
    assert.equal(patterns[0].velocityVector, null);
    assert.equal(patterns[0].growthPct, null);
    assert.equal(patterns[0].description, "Fallback description");
  });

  it("merges fallback patterns with velocity vectors when live trends has fewer than 3 items", () => {
    const trends = [
      {
        cluster_id: "c1",
        trend_name: "Quick Commerce",
        representative_title: "Quick Commerce Surge",
        cluster_type: "cross_company_trend",
        primary_category: "Logistics",
        momentum: { label: "surging", vector: [2, 4, 6] },
        distinct_story_count: 12,
        raw_event_count: 12,
        companies_involved: ["Flipkart", "Amazon India"],
        relevance_score: 0.9,
      },
    ];
    const fallback = [
      {
        id: "pat-2",
        tag: "Pricing",
        tag_color: "blue",
        title: "Zero-Commission Seller Tiers",
        companies: ["Shopsy", "Meesho"],
        companies_text: "Shopsy, Meesho",
        related_events_count: 5,
        competitors_count: 2,
        description: "Commission waivers expanding",
        visual_type: "trend_blocks",
        momentum_label: "building",
        velocity_vector: [1, 2, 3],
      },
    ];

    const patterns = buildOverviewPatterns(trends, fallback);
    assert.equal(patterns.length, 2);
    assert.equal(patterns[0].growthPct, 200);
    assert.equal(patterns[1].momentumLabel, "building");
    assert.deepEqual(patterns[1].velocityVector, [1, 2, 3]);
    assert.equal(patterns[1].growthPct, 200);
  });
});

describe("buildVelocitySparkline", () => {
  it("computes 3 valid SVG coordinates and area path from velocity vector", () => {
    const geom = buildVelocitySparkline([4, 27, 0], 360, 84);
    assert.equal(geom.maxVal, 27);
    assert.equal(geom.coords.length, 3);
    assert.equal(geom.coords[0].label, "2w ago");
    assert.equal(geom.coords[1].value, 27);
    assert.equal(geom.coords[2].value, 0);
    // Peak (27) should have the smallest Y (highest on chart); 0 should have largest Y
    assert.ok(geom.coords[1].y < geom.coords[0].y);
    assert.ok(geom.coords[0].y < geom.coords[2].y);
    assert.ok(geom.areaPath.startsWith("M"));
    assert.ok(geom.linePoints.split(" ").length === 3);
  });
});

describe("buildTrendBubblePoints & getMomentumTheme", () => {
  it("positions bubbles within padded canvas bounds and assigns semantic themes", () => {
    const trends = [
      {
        cluster_id: "c1",
        trend_name: "T1",
        representative_title: "Breakout Wave",
        cluster_type: "cross_company_trend",
        primary_category: "AI",
        momentum: { label: "surging", vector: [2, 6, 12] },
        distinct_story_count: 15,
        raw_event_count: 30,
        companies_involved: ["A", "B", "C", "D"],
        relevance_score: 0.9,
      },
      {
        cluster_id: "c2",
        trend_name: "T2",
        representative_title: "Single Move",
        cluster_type: "single_company_storyline",
        primary_category: "Pricing",
        momentum: { label: "fading", vector: [8, 4, 0] },
        distinct_story_count: 3,
        raw_event_count: 4,
        companies_involved: ["A"],
        relevance_score: 0.5,
      },
    ];

    const bubbles = buildTrendBubblePoints(trends);
    assert.equal(bubbles.length, 2);
    assert.ok(bubbles[0].cxPct > bubbles[1].cxPct); // wider breadth is further right
    assert.ok(bubbles[0].cyPct < bubbles[1].cyPct); // higher volume is higher up (smaller Y)
    assert.ok(bubbles[0].radiusPx > bubbles[1].radiusPx); // higher relevance -> larger radius
    assert.equal(bubbles[0].theme.label, "Surging");
    assert.equal(getMomentumTheme("unknown").label, "Transient");
  });
});

describe("buildVelocityHeatmapRows & pickTopBreakoutTrend", () => {
  it("computes normalized heatmap cells, peak flags, and picks top breakout", () => {
    const trends = [
      {
        cluster_id: "c_fade",
        trend_name: "Fade",
        representative_title: "Cooling Trend",
        cluster_type: "cross_company_trend",
        primary_category: "Ops",
        momentum: { label: "fading", vector: [10, 4, 0] },
        distinct_story_count: 14,
        raw_event_count: 20,
        companies_involved: ["A", "B"],
        relevance_score: 0.7,
      },
      {
        cluster_id: "c_surge",
        trend_name: "Surge",
        representative_title: "Surging Trend",
        cluster_type: "cross_company_trend",
        primary_category: "Product",
        momentum: { label: "surging", vector: [1, 5, 12] },
        distinct_story_count: 18,
        raw_event_count: 25,
        companies_involved: ["A", "B", "C"],
        relevance_score: 0.95,
      },
    ];

    const top = pickTopBreakoutTrend(trends);
    assert.equal(top?.cluster_id, "c_surge");

    const rows = buildVelocityHeatmapRows(trends);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].clusterId, "c_surge");
    assert.equal(rows[0].cells[2].isPeak, true);
    assert.equal(rows[0].cells[2].intensity, 1);
    assert.equal(rows[1].cells[2].intensity, 0);
  });
});
