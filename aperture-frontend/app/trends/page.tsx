import { RANGES } from "@/lib/core-data";
import { getLiveTrendDetail, listLiveTrends } from "@/lib/trends-service";
import { TrendsWorkspace } from "@/components/trends/TrendsWorkspace";

export const dynamic = "force-dynamic";

export default async function TrendsPage({
  searchParams,
}: {
  searchParams: Promise<{ topic?: string; range?: string }>;
}) {
  const sp = await searchParams;
  const requestedTopic = sp?.topic || null;
  const requestedRange =
    sp?.range && RANGES.some((r) => r.id === sp.range) ? sp.range : RANGES[0].id;

  let initialTrends = null;
  let initialTopicDetail = null;
  let initialTargetKey = requestedTopic;

  try {
    if (requestedTopic) {
      const [trends, detail] = await Promise.all([
        listLiveTrends(),
        getLiveTrendDetail(requestedTopic, requestedRange),
      ]);
      initialTrends = trends;
      initialTopicDetail = detail;
    } else {
      const trends = await listLiveTrends();
      initialTrends = trends;
      const target = trends[0]?.id || null;
      initialTargetKey = target;
      if (target) {
        initialTopicDetail = await getLiveTrendDetail(target, requestedRange);
      }
    }
  } catch {
    // Gracefully fall back to client fetch if SSR query fails
  }

  return (
    <TrendsWorkspace
      initialTrends={initialTrends}
      initialTopicDetail={initialTopicDetail}
      initialTargetKey={initialTargetKey}
      initialRange={requestedRange}
    />
  );
}
