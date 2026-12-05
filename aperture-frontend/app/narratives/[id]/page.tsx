import { Suspense } from "react";
import { NarrativesWorkspace } from "@/components/narratives/NarrativesWorkspace";
import {
  getNarrativeClusterDetail,
  listNarrativeClusters,
} from "@/lib/narratives-service";

export const dynamic = "force-dynamic";

export default async function NarrativeDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  let initialListData = null;
  let initialDetail = null;

  try {
    const [listRes, detailRes] = await Promise.all([
      listNarrativeClusters({ sort: "cross-trend", limit: 12 }),
      getNarrativeClusterDetail(id, "all"),
    ]);
    initialListData = listRes;
    initialDetail = detailRes;
  } catch {
    // Gracefully fall back to client fetch
  }

  return (
    <Suspense fallback={<div className="p-10 text-sm text-gray-500">Loading narrative report...</div>}>
      <NarrativesWorkspace
        initialClusterId={id}
        initialListData={initialListData}
        initialDetail={initialDetail}
      />
    </Suspense>
  );
}
