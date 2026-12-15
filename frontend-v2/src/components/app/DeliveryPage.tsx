"use client";

import * as React from "react";
import { Bell, RefreshCw, AlertTriangle } from "lucide-react";
import { useWorkspace } from "./AppShell";
import { GlobalDriftReview } from "./battlecard/GlobalDriftReview";
import { PrismButton } from "./PrismPrimitives";
import { DeliveryConfigForm } from "./DeliveryConfigForm";

export function DeliveryPage() {
  const { targetCompany, tenantId } = useWorkspace();

  const [deliveryTab, setDeliveryTab] = React.useState<"drift" | "routing">("drift");
  const [refreshTrigger, setRefreshTrigger] = React.useState(0);

  return (
    <div className={`space-y-6 pb-16 ${deliveryTab === "routing" ? "max-w-3xl" : "max-w-6xl"}`}>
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
            Monitor competitive battlecard drift or configure notification channels.
          </p>
        </div>

        {deliveryTab === "routing" && (
          <PrismButton
            variant="light"
            size="sm"
            onClick={() => setRefreshTrigger((n) => n + 1)}
          >
            <RefreshCw className="w-3.5 h-3.5 text-[#70717a]" />
            <span>Refresh</span>
          </PrismButton>
        )}
      </div>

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
      ) : (
        <DeliveryConfigForm refreshTrigger={refreshTrigger} />
      )}
    </div>
  );
}
