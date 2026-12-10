-- ============================================================================
-- Migration 018: Event Aliases, Merge Tracking & Anchor Backfill
--
-- Adds:
-- 1. consolidated_events.merged_into_event_id: marks secondary events that were
--    merged into a canonical event_id via bridging signals.
-- 2. event_aliases: durable old_event_id -> canonical_event_id mapping so
--    external lookups or legacy references resolve cleanly.
-- 3. Backfill of url: anchors in event_anchors for any pre-017 events.
-- ============================================================================

ALTER TABLE IF EXISTS public.consolidated_events
    ADD COLUMN IF NOT EXISTS merged_into_event_id VARCHAR(64)
        REFERENCES public.consolidated_events(event_id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_consolidated_events_active
    ON public.consolidated_events(company_name, published_at DESC)
    WHERE merged_into_event_id IS NULL;

CREATE TABLE IF NOT EXISTS public.event_aliases (
    old_event_id VARCHAR(64) PRIMARY KEY,
    canonical_event_id VARCHAR(64) NOT NULL
        REFERENCES public.consolidated_events(event_id) ON DELETE CASCADE,
    merged_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_event_aliases_canonical
    ON public.event_aliases(canonical_event_id);

-- Backfill url: anchors for pre-017 consolidated_events using built-in sha256()
INSERT INTO public.event_anchors (company_name, anchor_key, event_id)
SELECT DISTINCT
    LOWER(TRIM(ce.company_name)) AS company_name,
    'url:' || SUBSTR(ENCODE(SHA256(CONVERT_TO(TRIM(rs.url), 'UTF8')), 'hex'), 1, 24) AS anchor_key,
    ce.event_id
FROM public.consolidated_events ce
JOIN public.event_signals es ON es.event_id = ce.event_id
JOIN public.raw_signals rs ON rs.id = es.signal_id
WHERE ce.merged_into_event_id IS NULL
  AND rs.url IS NOT NULL
  AND TRIM(rs.url) <> ''
ON CONFLICT (company_name, anchor_key) DO NOTHING;
