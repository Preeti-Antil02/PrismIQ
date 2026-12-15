"use client";

import * as React from "react";
import {
  Plus,
  Trash2,
  PauseCircle,
  PlayCircle,
  Sparkles,
  X,
} from "lucide-react";
import { useWorkspace } from "./AppShell";
import {
  PrismCard,
  PrismButton,
  PrismEmptyState,
  PrismLoadingSkeleton,
} from "./PrismPrimitives";
import {
  fetchWorkspaceTopics,
  createWorkspaceTopic,
  updateTopicStatus,
  deleteWorkspaceTopic,
  type ResearchTopic,
} from "@/lib/api";

interface TopicsManagerProps {
  refreshTrigger?: number;
}

export function TopicsManager({ refreshTrigger = 0 }: TopicsManagerProps) {
  const { targetCompany, tenantId, pipelineSyncVersion, refreshConfig } = useWorkspace();

  const [loading, setLoading] = React.useState(true);
  const [topics, setTopics] = React.useState<ResearchTopic[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [actionBanner, setActionBanner] = React.useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null);

  const [modalOpen, setModalOpen] = React.useState(false);
  const [topicLabel, setTopicLabel] = React.useState("");
  const [keywordsText, setKeywordsText] = React.useState("");
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  const loadTopics = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchWorkspaceTopics(true, tenantId);
      setTopics(list || []);
    } catch (err: any) {
      setError(err.message || "Failed to load focus topics");
    } finally {
      setLoading(false);
    }
  }, [tenantId, pipelineSyncVersion, refreshTrigger]);

  React.useEffect(() => {
    setModalOpen(false);
    setTopicLabel("");
    setKeywordsText("");
    setConfirmDeleteId(null);
    setActionBanner(null);
    loadTopics();
  }, [loadTopics]);

  React.useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modalOpen]);

  const handleCreateTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = topicLabel.trim();
    if (!clean) return;
    setIsSubmitting(true);
    setActionBanner(null);
    try {
      const keywords = keywordsText
        .split(",")
        .map((k) => k.trim())
        .filter(Boolean);
      await createWorkspaceTopic(clean, keywords.length > 0 ? keywords : [clean], tenantId);
      setTopicLabel("");
      setKeywordsText("");
      setModalOpen(false);
      await loadTopics();
      await refreshConfig();
      setActionBanner({ type: "success", text: `Topic "${clean}" added for ${targetCompany}.` });
    } catch (err: any) {
      setActionBanner({ type: "error", text: `Failed to add topic: ${err.message}` });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleStatus = async (topic: ResearchTopic) => {
    const newStatus = !(topic.is_active ?? true);
    setActionBanner(null);
    try {
      await updateTopicStatus(topic.id, newStatus, tenantId);
      await loadTopics();
      await refreshConfig();
      setActionBanner({
        type: "success",
        text: `${topic.topic_label} ${newStatus ? "resumed" : "paused"}.`,
      });
    } catch (err: any) {
      setActionBanner({ type: "error", text: `Could not update status: ${err.message}` });
    }
  };

  const handleDelete = async (topicId: string, label: string) => {
    setActionBanner(null);
    try {
      await deleteWorkspaceTopic(topicId, tenantId);
      setConfirmDeleteId(null);
      await loadTopics();
      await refreshConfig();
      setActionBanner({ type: "success", text: `Removed topic "${label}".` });
    } catch (err: any) {
      setActionBanner({ type: "error", text: `Could not remove topic: ${err.message}` });
    }
  };

  return (
    <>
      <PrismCard className="p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="app-title-sm">Focus Topics & Keywords</h3>
            <p className="text-xs text-[#64748b] mt-0.5">
              Topics prioritized across Research Radar sweeps, Signal classification, and Executive Briefs.
            </p>
          </div>
          <PrismButton variant="dark" size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="w-3.5 h-3.5" />
            <span>Add Topic</span>
          </PrismButton>
        </div>

        {actionBanner && (
          <div
            className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between ${
              actionBanner.type === "success"
                ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                : "bg-rose-50 border-rose-200 text-rose-800"
            }`}
          >
            <span>{actionBanner.text}</span>
            <button
              type="button"
              onClick={() => setActionBanner(null)}
              className="opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="Dismiss message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {loading ? (
          <PrismLoadingSkeleton count={2} />
        ) : error ? (
          <PrismEmptyState
            title="Could Not Load Topics"
            description={error}
            actionText="Retry"
            onAction={loadTopics}
          />
        ) : topics.length === 0 ? (
          <div className="p-6 rounded-xl border border-dashed border-indigo-200/80 bg-white/60 text-center space-y-2">
            <p className="text-xs text-[#64748b]">
              No custom focus topics configured for {targetCompany} yet.
            </p>
            <PrismButton variant="light" size="sm" onClick={() => setModalOpen(true)}>
              <Plus className="w-3.5 h-3.5" />
              <span>Add First Topic</span>
            </PrismButton>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {topics.map((topic) => {
              const isActive = topic.is_active ?? true;
              return (
                <div
                  key={topic.id}
                  className={`p-4 rounded-xl border bg-white/85 flex flex-col justify-between gap-3 ${
                    isActive ? "border-indigo-100" : "border-zinc-200 opacity-75"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-[#5b4fe9] shrink-0" />
                      <span className="text-sm font-bold text-[#0f172a]">
                        {topic.topic_label}
                      </span>
                    </div>
                    <span
                      className={`app-pill text-[10px] font-bold uppercase ${
                        isActive
                          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                          : "bg-zinc-100 text-zinc-600 border-zinc-200"
                      }`}
                    >
                      {isActive ? "Active" : "Paused"}
                    </span>
                  </div>

                  {topic.keywords && topic.keywords.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {topic.keywords.slice(0, 5).map((kw) => (
                        <span
                          key={kw}
                          className="px-2 py-0.5 rounded-md bg-zinc-100 text-[11px] font-medium text-[#475569]"
                        >
                          {kw}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2 border-t border-zinc-100">
                    <button
                      type="button"
                      onClick={() => handleToggleStatus(topic)}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#475569] hover:text-[#0f172a] cursor-pointer"
                    >
                      {isActive ? (
                        <>
                          <PauseCircle className="w-3.5 h-3.5 text-amber-500" />
                          <span>Pause</span>
                        </>
                      ) : (
                        <>
                          <PlayCircle className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Resume</span>
                        </>
                      )}
                    </button>

                    {confirmDeleteId === topic.id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDelete(topic.id, topic.topic_label)}
                          className="px-2 py-0.5 rounded bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="text-[11px] text-[#64748b] hover:text-[#0f172a] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(topic.id)}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-rose-600 hover:text-rose-700 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </PrismCard>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/30 backdrop-blur-xs"
          onClick={() => setModalOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-label="Add Focus Topic"
        >
          <div
            className="w-full max-w-md rounded-2xl bg-white border border-indigo-100 shadow-2xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="app-title-sm">Add Focus Topic</h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 rounded-lg text-[#9ca3af] hover:text-[#0f172a] cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateTopic} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-[#17171b] mb-1.5">
                  Topic Name
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g. Enterprise Pricing Shifts"
                  value={topicLabel}
                  onChange={(e) => setTopicLabel(e.target.value)}
                  className="app-search-input w-full max-w-none"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-[#17171b] mb-1.5">
                  Keywords (comma-separated, optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g. pricing, seat-based, enterprise tier"
                  value={keywordsText}
                  onChange={(e) => setKeywordsText(e.target.value)}
                  className="app-search-input w-full max-w-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <PrismButton
                  type="button"
                  variant="light"
                  size="sm"
                  onClick={() => setModalOpen(false)}
                >
                  Cancel
                </PrismButton>
                <PrismButton type="submit" variant="dark" size="sm" disabled={isSubmitting}>
                  {isSubmitting ? "Saving..." : "Save Topic"}
                </PrismButton>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
