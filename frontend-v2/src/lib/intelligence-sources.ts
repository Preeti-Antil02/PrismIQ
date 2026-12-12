import type {
  CrmWinLossSummary,
  CustomerFeedbackRecord,
  CustomerFeedbackTheme,
} from "./api";

export type IntelligenceSourceTab = "internal" | "crm" | "reviews";

export const FIELD_CHANNELS = new Set([
  "pumble_field",
  "in_app_field",
  "interview",
  "support_ticket",
  "notes",
]);

export const REVIEW_CHANNELS = new Set([
  "g2",
  "capterra",
  "trustradius",
  "reddit",
  "customer_review",
  "survey",
]);

export interface PartitionedFeedback {
  fieldRecords: CustomerFeedbackRecord[];
  reviewRecords: CustomerFeedbackRecord[];
}

/**
 * Partition tenant feedback records into internal field intelligence vs.
 * external customer reviews. Any unrecognized non-field channel is routed to
 * `reviewRecords` so records are never silently dropped.
 */
export function partitionFeedbackRecords(
  records: CustomerFeedbackRecord[]
): PartitionedFeedback {
  const fieldRecords: CustomerFeedbackRecord[] = [];
  const reviewRecords: CustomerFeedbackRecord[] = [];

  for (const record of records || []) {
    const channel = String(record?.feedback_channel || "").trim().toLowerCase();
    if (FIELD_CHANNELS.has(channel)) {
      fieldRecords.push(record);
    } else {
      reviewRecords.push(record);
    }
  }

  return { fieldRecords, reviewRecords };
}

/**
 * Dynamically choose the initial active tab, prioritizing Public Reviews
 * (`reviews` -> `internal` -> `crm`) and defaulting to `reviews` when all
 * sources are empty so solo users have a 1-click public data action.
 */
export function pickDefaultSourceTab(counts: {
  fieldCount: number;
  crmDealsCount: number;
  themeCount: number;
  reviewCount: number;
}): IntelligenceSourceTab {
  if (counts.themeCount > 0 || counts.reviewCount > 0) return "reviews";
  if (counts.fieldCount > 0) return "internal";
  if (counts.crmDealsCount > 0) return "crm";
  return "reviews";
}

export function formatArrCompact(amount: number): string {
  if (!amount || !Number.isFinite(amount)) return "$0";
  if (amount >= 1_000_000) return `$${(amount / 1_000_000).toFixed(1)}M`;
  if (amount >= 1_000) return `$${Math.round(amount / 1_000)}k`;
  return `$${Math.round(amount)}`;
}

const CHANNEL_LABELS: Record<string, string> = {
  pumble_field: "Pumble",
  in_app_field: "Field Note",
  interview: "Interview",
  support_ticket: "Support",
  notes: "Notes",
  g2: "G2",
  capterra: "Capterra",
  trustradius: "TrustRadius",
  reddit: "Reddit",
  customer_review: "Review",
  survey: "Survey",
};

export function formatChannelLabel(channel?: string | null): string {
  const norm = String(channel || "").trim().toLowerCase();
  if (!norm) return "Note";
  if (CHANNEL_LABELS[norm]) return CHANNEL_LABELS[norm];
  return norm
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function buildSourceCounts(params: {
  fieldRecords: CustomerFeedbackRecord[];
  crmSummary: CrmWinLossSummary | null;
  reviewRecords: CustomerFeedbackRecord[];
  feedbackThemes: CustomerFeedbackTheme[];
}) {
  const fieldCount = params.fieldRecords.length;
  const crmDealsCount = params.crmSummary?.total_deals ?? 0;
  const themeCount = params.feedbackThemes.length;
  const reviewCount = params.reviewRecords.length;
  const reviewDisplayCount = themeCount > 0 ? themeCount : reviewCount;

  return {
    fieldCount,
    crmDealsCount,
    themeCount,
    reviewCount,
    reviewDisplayCount,
  };
}
