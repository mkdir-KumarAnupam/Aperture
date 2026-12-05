"use client";

import { Suspense } from "react";
import { NarrativesWorkspace } from "@/components/narratives/NarrativesWorkspace";

export default function NarrativesPage() {
  return (
    <Suspense fallback={<div className="p-10 text-sm text-gray-500">Loading narratives...</div>}>
      <NarrativesWorkspace />
    </Suspense>
  );
}
