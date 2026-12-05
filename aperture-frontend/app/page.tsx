import { listLiveTrends, type LiveTrendSummary } from "@/lib/trends-service";
import { HomeClient } from "@/components/HomeClient";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  let initialTopics: LiveTrendSummary[] = [];
  try {
    initialTopics = await listLiveTrends();
  } catch {
    // Gracefully fall back to client fetch if DB is unreachable during SSR
  }

  return <HomeClient initialTopics={initialTopics} />;
}
