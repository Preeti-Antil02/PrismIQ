-- ============================================================================
-- Migration 016: Field Intel, Pumble Delivery/Inbound, CRM Deals & Ingestion Jobs
-- Part of PrismIQ Multi-Source Intelligence Phase 1
--
-- Adds / Updates:
-- 1. tenant_delivery_configs: Generalizes Slack-only config to channel_type ('pumble', 'slack', 'generic_webhook')
-- 2. customer_feedback_records: Relaxes strict companies(name) FK for emerging competitors, adds dedup & metadata columns
-- 3. customer_feedback_themes: Relaxes strict companies(name) FK, adds aspect column & upsert index
-- 4. crm_competitive_deals: Read-only competitive deal attribution table under RLS
-- 5. ingestion_jobs: Async batch job tracking table under RLS
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Generalize tenant_delivery_configs for Pumble + Channel-Agnostic Delivery
-- ----------------------------------------------------------------------------
ALTER TABLE IF EXISTS tenant_delivery_configs
    ADD COLUMN IF NOT EXISTS channel_type VARCHAR(30) NOT NULL DEFAULT 'pumble',
    ADD COLUMN IF NOT EXISTS webhook_url TEXT,
    ADD COLUMN IF NOT EXISTS channel_name VARCHAR(100),
    ADD COLUMN IF NOT EXISTS pumble_channel_id VARCHAR(100),
    ADD COLUMN IF NOT EXISTS pumble_api_key_encrypted TEXT,
    ADD COLUMN IF NOT EXISTS inbound_enabled BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE tenant_delivery_configs
SET
    webhook_url = COALESCE(webhook_url, slack_webhook_url),
    channel_name = COALESCE(channel_name, slack_channel),
    channel_type = CASE
        WHEN slack_webhook_url IS NOT NULL AND slack_webhook_url LIKE 'https://hooks.slack.com/%' THEN 'slack'
        ELSE channel_type
    END
WHERE webhook_url IS NULL OR channel_name IS NULL;

-- ----------------------------------------------------------------------------
-- 2. Upgrade customer_feedback_records for Unknown Competitors & Dedup
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    fk_rec RECORD;
BEGIN
    FOR fk_rec IN
        SELECT tc.constraint_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
         AND tc.table_schema = kcu.table_schema
        WHERE tc.table_schema = 'public'
          AND tc.table_name = 'customer_feedback_records'
          AND tc.constraint_type = 'FOREIGN KEY'
          AND kcu.column_name = 'company_name'
    LOOP
        EXECUTE format('ALTER TABLE public.customer_feedback_records DROP CONSTRAINT IF EXISTS %I;', fk_rec.constraint_name);
    END LOOP;
END $$;

ALTER TABLE IF EXISTS customer_feedback_records
    ADD COLUMN IF NOT EXISTS raw_competitor_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS canonical_company_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS content_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS external_id VARCHAR(255),
    ADD COLUMN IF NOT EXISTS objection_summary TEXT,
    ADD COLUMN IF NOT EXISTS confidence VARCHAR(20) DEFAULT 'Medium',
    ADD COLUMN IF NOT EXISTS classification_source VARCHAR(30) DEFAULT 'regex';

CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_tenant_content_hash
    ON customer_feedback_records(tenant_id, content_hash)
    WHERE content_hash IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_tenant_channel_ext
    ON customer_feedback_records(tenant_id, feedback_channel, external_id)
    WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_feedback_canonical_comp
    ON customer_feedback_records(tenant_id, canonical_company_name);

-- ----------------------------------------------------------------------------
-- 3. Upgrade customer_feedback_themes for Unknown Competitors & Upsert
-- ----------------------------------------------------------------------------
DO $$
DECLARE
    fk_rec RECORD;
BEGIN
    FOR fk_rec IN
        SELECT tc.constraint_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name
         AND tc.table_schema = kcu.table_schema
        WHERE tc.table_schema = 'public'
          AND tc.table_name = 'customer_feedback_themes'
          AND tc.constraint_type = 'FOREIGN KEY'
          AND kcu.column_name = 'company_name'
    LOOP
        EXECUTE format('ALTER TABLE public.customer_feedback_themes DROP CONSTRAINT IF EXISTS %I;', fk_rec.constraint_name);
    END LOOP;
END $$;

ALTER TABLE IF EXISTS customer_feedback_themes
    ADD COLUMN IF NOT EXISTS aspect VARCHAR(100) DEFAULT 'General';

CREATE UNIQUE INDEX IF NOT EXISTS uq_feedback_themes_tenant_comp_cat_aspect
    ON customer_feedback_themes(tenant_id, company_name, category, COALESCE(aspect, 'General'));

-- ----------------------------------------------------------------------------
-- 4. CRM Competitive Deals Table (Read-Only Attribution)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS crm_competitive_deals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    crm_provider VARCHAR(30) NOT NULL DEFAULT 'csv', -- 'csv', 'hubspot'
    external_deal_id VARCHAR(255) NOT NULL,
    deal_name VARCHAR(255),
    raw_competitor_name VARCHAR(255),
    canonical_company_name VARCHAR(255),
    outcome VARCHAR(20) NOT NULL, -- 'won', 'lost', 'open'
    deal_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
    currency VARCHAR(10) NOT NULL DEFAULT 'USD',
    customer_segment VARCHAR(100) NOT NULL DEFAULT 'general',
    loss_reason_category VARCHAR(100),
    loss_reason_detail TEXT,
    closed_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_crm_deal_tenant_provider_ext UNIQUE (tenant_id, crm_provider, external_deal_id)
);

CREATE INDEX IF NOT EXISTS idx_crm_deals_tenant ON crm_competitive_deals(tenant_id);
CREATE INDEX IF NOT EXISTS idx_crm_deals_canonical_comp ON crm_competitive_deals(tenant_id, canonical_company_name);
CREATE INDEX IF NOT EXISTS idx_crm_deals_outcome ON crm_competitive_deals(tenant_id, outcome);
CREATE INDEX IF NOT EXISTS idx_crm_deals_closed_at ON crm_competitive_deals(closed_at DESC);

ALTER TABLE crm_competitive_deals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_all ON crm_competitive_deals;
CREATE POLICY tenant_isolation_all ON crm_competitive_deals FOR ALL TO authenticated
    USING (tenant_id = (SELECT auth.uid())) WITH CHECK (tenant_id = (SELECT auth.uid()));

-- ----------------------------------------------------------------------------
-- 5. Ingestion Jobs Table (Async Batch Processing)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ingestion_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    job_type VARCHAR(50) NOT NULL, -- 'review_csv', 'crm_csv', 'pumble_sync', 'review_collect'
    status VARCHAR(30) NOT NULL DEFAULT 'queued', -- 'queued', 'processing', 'completed', 'partial_failed', 'failed'
    total_rows INTEGER NOT NULL DEFAULT 0,
    processed_rows INTEGER NOT NULL DEFAULT 0,
    duplicate_rows INTEGER NOT NULL DEFAULT 0,
    failed_rows INTEGER NOT NULL DEFAULT 0,
    error_summary JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_tenant ON ingestion_jobs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_status ON ingestion_jobs(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_created ON ingestion_jobs(created_at DESC);

ALTER TABLE ingestion_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_all ON ingestion_jobs;
CREATE POLICY tenant_isolation_all ON ingestion_jobs FOR ALL TO authenticated
    USING (tenant_id = (SELECT auth.uid())) WITH CHECK (tenant_id = (SELECT auth.uid()));
