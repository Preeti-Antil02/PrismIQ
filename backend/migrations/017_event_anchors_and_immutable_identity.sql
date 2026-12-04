-- ============================================================================
-- Migration 017: Event Anchors Index & Immutable Event Identity Metadata
--
-- Adds:
-- 1. consolidated_events.earliest_source_at: mutable metadata tracking the
--    earliest published_at across all signals linked to an event (kept in
--    sync with first_detected_at for backward compatibility).
-- 2. event_anchors: deterministic (company_name, anchor_key) -> event_id index
--    for cross-run incremental signal-to-event consolidation without changing
--    an existing event's immutable event_id.
-- ============================================================================

ALTER TABLE IF EXISTS public.consolidated_events
    ADD COLUMN IF NOT EXISTS earliest_source_at TIMESTAMPTZ;

UPDATE public.consolidated_events
SET earliest_source_at = first_detected_at
WHERE earliest_source_at IS NULL
  AND first_detected_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.event_anchors (
    company_name VARCHAR(255) NOT NULL,
    anchor_key VARCHAR(255) NOT NULL,
    event_id VARCHAR(64) NOT NULL REFERENCES public.consolidated_events(event_id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (company_name, anchor_key)
);

CREATE INDEX IF NOT EXISTS idx_event_anchors_event_id
    ON public.event_anchors(event_id);
