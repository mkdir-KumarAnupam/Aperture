import { Suspense } from "react";
import { NarrativesWorkspace } from "@/components/narratives/NarrativesWorkspace";
import {
  getNarrativeClusterDetail,
  listNarrativeClusters,
} from "@/lib/narratives-service";

export const dynamic = "force-dynamic";

export default async function NarrativesPage({
  searchParams,
}: {
  searchParams: Promise<{ story?: string }>;
}) {
  const sp = await searchParams;
  const requestedStoryId = sp?.story || null;

  let initialListData = null;
  let initialDetail = null;
  let initialClusterId = requestedStoryId;

  try {
    const listRes = await listNarrativeClusters({
      sort: "cross-trend",
      limit: 12,
    });
    initialListData = listRes;
    if (requestedStoryId) {
      initialClusterId = requestedStoryId;
      initialDetail = await getNarrativeClusterDetail(requestedStoryId, "all");
    }
  } catch {
    // Gracefully fall back to client fetch if DB is temporarily unreachable during SSR
  }

  return (
    <Suspense fallback={<div className="p-10 text-sm text-gray-500">Loading narratives...</div>}>
      <NarrativesWorkspace
        initialClusterId={initialClusterId}
        initialListData={initialListData}
        initialDetail={initialDetail}
      />
    </Suspense>
  );
}
