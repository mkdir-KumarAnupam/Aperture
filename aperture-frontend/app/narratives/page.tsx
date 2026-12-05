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
    const targetId = requestedStoryId || listRes.clusters[0]?.id || null;
    initialClusterId = targetId;
    if (targetId) {
      initialDetail = await getNarrativeClusterDetail(targetId, "all");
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
