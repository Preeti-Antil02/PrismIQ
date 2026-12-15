"use client";

import * as React from "react";
import { RefreshCw } from "lucide-react";
import { useWorkspace } from "./AppShell";
import { PrismButton } from "./PrismPrimitives";
import { TopicsManager } from "./TopicsManager";

export function TopicsPage() {
  const { targetCompany } = useWorkspace();
  const [refreshTrigger, setRefreshTrigger] = React.useState(0);

  return (
    <div className="space-y-8 pb-16">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-[rgba(20,20,30,0.07)]">
        <div>
          <div className="app-eyebrow mb-2">
            <span className="app-dot" />
            Research Configuration
          </div>
          <h1 className="app-title-lg">
            Research Topics for <span className="app-gradient-text">{targetCompany}</span>
          </h1>
          <p className="app-caption mt-1 max-w-2xl">
            Configure the technical domains and keywords monitored during academic, preprint, and patent sweeps.
          </p>
        </div>

        <PrismButton
          variant="light"
          size="sm"
          onClick={() => setRefreshTrigger((n) => n + 1)}
        >
          <RefreshCw className="w-3.5 h-3.5 text-[#70717a]" />
          <span>Refresh</span>
        </PrismButton>
      </div>

      <TopicsManager refreshTrigger={refreshTrigger} />
    </div>
  );
}
