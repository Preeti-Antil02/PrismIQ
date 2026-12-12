import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  partitionFeedbackRecords,
  pickDefaultSourceTab,
  formatArrCompact,
  formatChannelLabel,
  buildSourceCounts,
} from "../intelligence-sources.ts";

function makeFeedback(overrides = {}) {
  return {
    id: overrides.id || "fb-1",
    tenant_id: overrides.tenant_id || "tenant-a",
    company_name: overrides.company_name || "Competitor X",
    feedback_channel: overrides.feedback_channel || "in_app_field",
    category: overrides.category || "pricing_complaint",
    sentiment: overrides.sentiment || "negative",
    raw_quote: overrides.raw_quote || "Sample customer quote",
    aspect: overrides.aspect || "Pricing & Packaging",
    created_at: overrides.created_at || "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("partitionFeedbackRecords", () => {
  it("separates field channels and review channels case-insensitively", () => {
    const records = [
      makeFeedback({ id: "1", feedback_channel: "pumble_field" }),
      makeFeedback({ id: "2", feedback_channel: "IN_APP_FIELD" }),
      makeFeedback({ id: "3", feedback_channel: "support_ticket" }),
      makeFeedback({ id: "4", feedback_channel: "G2" }),
      makeFeedback({ id: "5", feedback_channel: "reddit" }),
      makeFeedback({ id: "6", feedback_channel: "customer_review" }),
    ];

    const { fieldRecords, reviewRecords } = partitionFeedbackRecords(records);
    assert.deepEqual(
      fieldRecords.map((r) => r.id),
      ["1", "2", "3"]
    );
    assert.deepEqual(
      reviewRecords.map((r) => r.id),
      ["4", "5", "6"]
    );
  });

  it("routes unrecognized non-field channels to reviewRecords instead of dropping them", () => {
    const records = [
      makeFeedback({ id: "u1", feedback_channel: "trustpilot" }),
      makeFeedback({ id: "u2", feedback_channel: "" }),
    ];

    const { fieldRecords, reviewRecords } = partitionFeedbackRecords(records);
    assert.equal(fieldRecords.length, 0);
    assert.deepEqual(
      reviewRecords.map((r) => r.id),
      ["u1", "u2"]
    );
  });
});

describe("pickDefaultSourceTab", () => {
  it("prefers reviews when either themes or raw reviews exist", () => {
    assert.equal(
      pickDefaultSourceTab({
        fieldCount: 2,
        crmDealsCount: 10,
        themeCount: 3,
        reviewCount: 5,
      }),
      "reviews"
    );
    assert.equal(
      pickDefaultSourceTab({
        fieldCount: 2,
        crmDealsCount: 10,
        themeCount: 0,
        reviewCount: 2,
      }),
      "reviews"
    );
  });

  it("picks internal when reviews are empty and fieldCount > 0", () => {
    assert.equal(
      pickDefaultSourceTab({
        fieldCount: 2,
        crmDealsCount: 10,
        themeCount: 0,
        reviewCount: 0,
      }),
      "internal"
    );
  });

  it("picks crm when only crmDealsCount > 0", () => {
    assert.equal(
      pickDefaultSourceTab({
        fieldCount: 0,
        crmDealsCount: 7,
        themeCount: 0,
        reviewCount: 0,
      }),
      "crm"
    );
  });

  it("falls back to reviews when all sources are empty", () => {
    assert.equal(
      pickDefaultSourceTab({
        fieldCount: 0,
        crmDealsCount: 0,
        themeCount: 0,
        reviewCount: 0,
      }),
      "reviews"
    );
  });
});

describe("formatArrCompact", () => {
  it("formats zero, thousands, and millions cleanly", () => {
    assert.equal(formatArrCompact(0), "$0");
    assert.equal(formatArrCompact(Number.NaN), "$0");
    assert.equal(formatArrCompact(750), "$750");
    assert.equal(formatArrCompact(42_400), "$42k");
    assert.equal(formatArrCompact(1_850_000), "$1.9M");
  });
});

describe("formatChannelLabel", () => {
  it("maps known channels and formats unknown channels dynamically", () => {
    assert.equal(formatChannelLabel("pumble_field"), "Pumble");
    assert.equal(formatChannelLabel("in_app_field"), "Field Note");
    assert.equal(formatChannelLabel("g2"), "G2");
    assert.equal(formatChannelLabel("app_store"), "App Store");
    assert.equal(formatChannelLabel(""), "Note");
  });
});

describe("buildSourceCounts", () => {
  it("computes counts dynamically and falls back to reviewCount when themes are empty", () => {
    const fieldRecords = [makeFeedback({ id: "f1" })];
    const reviewRecords = [
      makeFeedback({ id: "r1", feedback_channel: "g2" }),
      makeFeedback({ id: "r2", feedback_channel: "reddit" }),
    ];
    const crmSummary = {
      tenant_id: "t1",
      total_deals: 12,
      decided_deals: 10,
      overall_win_rate: 60,
      total_won_arr: 120000,
      total_lost_arr: 80000,
      total_open_pipeline_at_risk: 25000,
      unattributed_deals_count: 1,
      competitors: [],
    };

    const withoutThemes = buildSourceCounts({
      fieldRecords,
      crmSummary,
      reviewRecords,
      feedbackThemes: [],
    });
    assert.equal(withoutThemes.fieldCount, 1);
    assert.equal(withoutThemes.crmDealsCount, 12);
    assert.equal(withoutThemes.reviewCount, 2);
    assert.equal(withoutThemes.reviewDisplayCount, 2);

    const themes = [
      {
        id: "th1",
        company_name: "Comp A",
        theme_title: "Onboarding friction",
        category: "onboarding_issue",
        occurrence_count: 5,
        sample_size: 5,
        sentiment_breakdown: { positive: 0, negative: 5, neutral: 0 },
        representative_quotes: [],
        is_competitive_opportunity: true,
        confidence: "High",
      },
    ];
    const withThemes = buildSourceCounts({
      fieldRecords,
      crmSummary,
      reviewRecords,
      feedbackThemes: themes,
    });
    assert.equal(withThemes.reviewDisplayCount, 1);
  });
});
