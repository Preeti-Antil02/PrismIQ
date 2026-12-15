"use client";

import * as React from "react";
import { SettingsPage } from "@/components/app/SettingsPage";

export default function Page() {
  return (
    <React.Suspense
      fallback={
        <div className="p-8 text-center text-xs text-[#70717a]">
          Loading workspace settings...
        </div>
      }
    >
      <SettingsPage />
    </React.Suspense>
  );
}
