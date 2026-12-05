"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { NarrativesWorkspace } from "@/components/narratives/NarrativesWorkspace";

function NarrativeDetailContent() {
  const params = useParams<{ id: string }>();
  const clusterId = params?.id || null;
  return <NarrativesWorkspace initialClusterId={clusterId} />;
}

export default function NarrativeDetailPage() {
  return (
    <Suspense fallback={<div className="p-10 text-sm text-gray-500">Loading narrative report...</div>}>
      <NarrativeDetailContent />
    </Suspense>
  );
}
