"use client";

import * as React from "react";
import {
  Bell,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Send,
  Eye,
  EyeOff,
  RefreshCw,
  AlertTriangle,
  Target,
  Sparkles,
} from "lucide-react";
import { useWorkspace } from "./AppShell";
import { GlobalDriftReview } from "./battlecard/GlobalDriftReview";
import {
  PrismCard,
  PrismButton,
  PrismEmptyState,
  PrismLoadingSkeleton,
  PrismSectionHeader,
} from "./PrismPrimitives";
import {
  fetchDeliveryConfig,
  saveDeliveryConfig,
  triggerPumbleSync,
  type DeliveryConfig,
} from "@/lib/api";

export function DeliveryPage() {
  const { targetCompany, tenantId, pipelineSyncVersion } = useWorkspace();

  const [deliveryTab, setDeliveryTab] = React.useState<"drift" | "routing">("drift");
  const [loading, setLoading] = React.useState(true);
  const [config, setConfig] = React.useState<DeliveryConfig | null>(null);
  const [channelType, setChannelType] = React.useState<"pumble" | "slack" | "generic_webhook">("pumble");
  const [webhookUrl, setWebhookUrl] = React.useState("");
  const [channel, setChannel] = React.useState("");
  const [cadence, setCadence] = React.useState("daily");
  const [isEnabled, setIsEnabled] = React.useState(false);
  const [pumbleChannelId, setPumbleChannelId] = React.useState("");
  const [pumbleApiKey, setPumbleApiKey] = React.useState("");
  const [inboundEnabled, setInboundEnabled] = React.useState(false);
  const [syncingPumble, setSyncingPumble] = React.useState(false);
  const [syncMessage, setSyncMessage] = React.useState<string | null>(null);
  const [showWebhook, setShowWebhook] = React.useState(false);
  const [isSaving, setIsSaving] = React.useState(false);
  const [successMessage, setSuccessMessage] = React.useState<string | null>(null);
  const [saveError, setSaveError] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const loadDelivery = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    setSaveError(null);
    try {
      const cfg = await fetchDeliveryConfig(tenantId);
      setConfig(cfg);
      const ct = (cfg?.channel_type || "pumble") as "pumble" | "slack" | "generic_webhook";
      setChannelType(ct);
      setWebhookUrl(cfg?.webhook_url || cfg?.slack_webhook_url || "");
      setChannel(cfg?.channel_name || cfg?.slack_channel || "#competitive-intelligence");
      setCadence(cfg?.delivery_cadence || "daily");
      setIsEnabled(Boolean(cfg?.is_enabled));
      setPumbleChannelId(cfg?.pumble_channel_id || "");
      setInboundEnabled(Boolean(cfg?.inbound_enabled));
    } catch (err: any) {
      setError(err.message || "Failed to load delivery configuration");
    } finally {
      setLoading(false);
    }
  }, [tenantId, pipelineSyncVersion]);

  React.useEffect(() => {
    setSuccessMessage(null);
    setSaveError(null);
    loadDelivery();
  }, [loadDelivery]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setSuccessMessage(null);
    setSaveError(null);
    try {
      const saved = await saveDeliveryConfig(
        {
          channel_type: channelType,
          webhook_url: webhookUrl.trim(),
          slack_webhook_url: webhookUrl.trim(),
          channel_name: channel.trim() || "#competitive-intelligence",
          is_active: isEnabled,
          delivery_cadence: cadence,
          pumble_channel_id: pumbleChannelId.trim() || null,
          pumble_api_key: pumbleApiKey.trim() || null,
          inbound_enabled: inboundEnabled,
        },
        tenantId
      );
      setConfig(saved);
      setWebhookUrl(saved.webhook_url || saved.slack_webhook_url || "");
      setChannel(saved.channel_name || saved.slack_channel || "");
      setCadence(saved.delivery_cadence || cadence);
      setIsEnabled(Boolean(saved.is_enabled));
      setPumbleChannelId(saved.pumble_channel_id || "");
      setPumbleApiKey("");
      setInboundEnabled(Boolean(saved.inbound_enabled));
      setSuccessMessage("Delivery preferences saved successfully.");
      setTimeout(() => setSuccessMessage(null), 4000);
    } catch (err: any) {
      setSaveError(`Could not save delivery preferences: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestPumbleSync = async () => {
    setSyncingPumble(true);
    setSyncMessage(null);
    try {
      const res = await triggerPumbleSync(tenantId);
      setSyncMessage(
        res.status === "skipped"
          ? "Save a Pumble Channel ID & API Key first."
          : `Synced: ${res.ingested || 0} new, ${res.duplicates || 0} duplicates.`
      );
    } catch (err: any) {
      setSyncMessage(`Sync failed: ${err.message}`);
    } finally {
      setSyncingPumble(false);
    }
  };

  const isConfigured = Boolean(config?.webhook_url || config?.slack_webhook_url);

  return (
    <div className={`space-y-6 pb-16 ${deliveryTab === "routing" ? "max-w-3xl" : "max-w-6xl"}`}>
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-[rgba(20,20,30,0.07)]">
        <div>
          <div className="app-eyebrow mb-2">
            <span className="app-dot" />
            Delivery & Intelligence Operations
          </div>
          <h1 className="app-title-lg">
            Delivery & Drift Operations for <span className="app-gradient-text">{targetCompany}</span>
          </h1>
          <p className="app-caption mt-1 max-w-xl">
            Monitor competitive battlecard drift or configure Slack notification channels.
          </p>
        </div>

        {deliveryTab === "routing" && (
          <PrismButton variant="light" size="sm" onClick={loadDelivery}>
            <RefreshCw className="w-3.5 h-3.5 text-[#70717a]" />
            <span>Refresh</span>
          </PrismButton>
        )}
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[rgba(20,20,30,0.08)]">
        <button
          type="button"
          onClick={() => setDeliveryTab("drift")}
          className={`pb-3 px-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 cursor-pointer ${
            deliveryTab === "drift"
              ? "border-amber-500 text-[#17171b] font-bold"
              : "border-transparent text-[#70717a] hover:text-[#17171b]"
          }`}
        >
          <AlertTriangle className="w-4 h-4 text-amber-500" />
          <span>Global Drift Review Queue</span>
          <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200">
            Live Queue
          </span>
        </button>
        <button
          type="button"
          onClick={() => setDeliveryTab("routing")}
          className={`pb-3 px-3 text-sm font-semibold border-b-2 transition-colors flex items-center gap-2 cursor-pointer ${
            deliveryTab === "routing"
              ? "border-[#17171b] text-[#17171b] font-bold"
              : "border-transparent text-[#70717a] hover:text-[#17171b]"
          }`}
        >
          <Bell className="w-4 h-4" />
          <span>Notification Channels</span>
        </button>
      </div>

      {deliveryTab === "drift" ? (
        <GlobalDriftReview tenantId={tenantId} />
      ) : loading ? (
        <PrismLoadingSkeleton count={3} />
      ) : error ? (
        <PrismEmptyState
          title="Delivery Preferences Unavailable"
          description={error}
          actionText="Retry"
          onAction={loadDelivery}
        />
      ) : (
        <div className="space-y-8">
          {/* Status Card */}
          <div className="p-5 rounded-2xl bg-white border border-[rgba(20,20,30,0.08)] shadow-xs flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center ${
                  isConfigured && isEnabled
                    ? "bg-emerald-50 text-emerald-600 border border-emerald-200"
                    : "bg-zinc-100 text-zinc-500"
                }`}
              >
                <Bell className="w-5 h-5" />
              </div>
              <div>
                <div className="text-sm font-bold text-[#17171b]">
                  Slack Webhook Integration
                </div>
                <div className="text-xs text-[#70717a]">
                  {isConfigured
                    ? isEnabled
                      ? "Active • Delivering automated executive briefs"
                      : "Configured • Paused"
                    : "Not Configured • Add webhook URL below"}
                </div>
              </div>
            </div>

            <span
              className={`app-pill text-[10px] font-bold uppercase ${
                isConfigured && isEnabled
                  ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  : isConfigured
                  ? "bg-amber-50 text-amber-700 border border-amber-200"
                  : "bg-zinc-100 text-zinc-500 border border-zinc-200"
              }`}
            >
              {isConfigured && isEnabled ? "Active" : isConfigured ? "Paused" : "Inactive"}
            </span>
          </div>

          {successMessage && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              {successMessage}
            </div>
          )}

          {saveError && (
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{saveError}</span>
            </div>
          )}

          {/* Configuration Form */}
          <form onSubmit={handleSave} className="space-y-6">
            <PrismCard className="p-6 space-y-5">
              <div className="flex items-center justify-between gap-3">
                <h3 className="app-title-sm">Outbound Webhook Configuration</h3>
                <select
                  value={channelType}
                  onChange={(e) => setChannelType(e.target.value as "pumble" | "slack" | "generic_webhook")}
                  className="px-3 py-1.5 rounded-xl border border-indigo-200 bg-white text-xs font-bold text-[#0f172a]"
                >
                  <option value="pumble">Pumble (Recommended)</option>
                  <option value="slack">Slack</option>
                  <option value="generic_webhook">Generic HTTPS Webhook</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#17171b] mb-1.5">
                  Webhook URL
                </label>
                <div className="relative">
                  <input
                    type={showWebhook ? "text" : "password"}
                    placeholder={
                      channelType === "pumble"
                        ? "https://api.pumble.com/workspaces/.../incomingWebhooks/postMessage/..."
                        : channelType === "slack"
                        ? "https://hooks.slack.com/services/..."
                        : "https://..."
                    }
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    className="app-search-input w-full max-w-none pr-10 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => setShowWebhook(!showWebhook)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#9ca3af] hover:text-[#17171b]"
                  >
                    {showWebhook ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-[#9ca3af] mt-1">
                  {channelType === "pumble"
                    ? "Incoming webhook URL from Pumble Workspace Settings → Incoming Webhooks."
                    : "Incoming webhook URL for automated daily competitive intelligence digests."}
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#17171b] mb-1.5">
                  Target Channel
                </label>
                <input
                  type="text"
                  placeholder="#competitive-intel"
                  value={channel}
                  onChange={(e) => setChannel(e.target.value)}
                  className="app-search-input w-full max-w-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-[#17171b] mb-1.5">
                  Delivery Cadence
                </label>
                <select
                  value={cadence}
                  onChange={(e) => setCadence(e.target.value)}
                  className="app-search-input w-full max-w-none text-xs font-semibold"
                >
                  <option value="daily">Daily Morning Digest (08:00 UTC)</option>
                  <option value="realtime">Real-Time on Must-Know Critical Events</option>
                  <option value="weekly">Weekly Synthesis Brief (Monday)</option>
                </select>
              </div>

              <div className="pt-2 flex items-center justify-between border-t border-[rgba(20,20,30,0.06)]">
                <div>
                  <div className="text-xs font-bold text-[#17171b]">
                    Enable Outbound Delivery
                  </div>
                  <div className="text-[11px] text-[#70717a]">
                    Toggle automated delivery on or off without removing credentials.
                  </div>
                </div>

                <input
                  type="checkbox"
                  checked={isEnabled}
                  onChange={(e) => setIsEnabled(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#5b4fe9] focus:ring-[#5b4fe9] cursor-pointer"
                />
              </div>
            </PrismCard>

            {/* Inbound Pumble Channel Sync */}
            <PrismCard className="p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="app-title-sm">Inbound Pumble Channel Sync</h3>
                  <p className="text-[11px] text-[#70717a] mt-0.5">
                    Poll an opted-in Pumble channel (e.g. #competitive-intel) via Pumble API Addon.
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={inboundEnabled}
                  onChange={(e) => setInboundEnabled(e.target.checked)}
                  className="w-4 h-4 rounded accent-[#5b4fe9] cursor-pointer"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-[#17171b] mb-1.5">
                    Pumble Channel ID
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 66a1b2c3d4e5f6..."
                    value={pumbleChannelId}
                    onChange={(e) => setPumbleChannelId(e.target.value)}
                    className="app-search-input w-full max-w-none font-mono text-xs"
                  />
                </div>
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-bold text-[#17171b]">
                      Pumble API Addon Key
                    </label>
                    {config?.pumble_api_key_configured && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                        Configured
                      </span>
                    )}
                  </div>
                  <input
                    type="password"
                    placeholder={config?.pumble_api_key_configured ? "•••••••• (leave blank to keep)" : "Paste /api-keys generate token"}
                    value={pumbleApiKey}
                    onChange={(e) => setPumbleApiKey(e.target.value)}
                    className="app-search-input w-full max-w-none font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-xs text-[#64748b]">{syncMessage || ""}</span>
                <PrismButton
                  type="button"
                  variant="light"
                  size="sm"
                  onClick={handleTestPumbleSync}
                  disabled={syncingPumble}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingPumble ? "animate-spin" : ""}`} />
                  <span>{syncingPumble ? "Syncing..." : "Test Sync Now"}</span>
                </PrismButton>
              </div>
            </PrismCard>

            <div className="flex justify-end">
              <PrismButton variant="dark" size="lg" type="submit" disabled={isSaving}>
                {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                <span>Save Preferences</span>
              </PrismButton>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
