import { listLiveTrends, type LiveTrendSummary } from "@/lib/trends-service";
import { DeskWorkspace } from "@/components/desk/DeskWorkspace";

export const dynamic = "force-dynamic";

export default async function ResearchDeskPage() {
  let initialTopics: LiveTrendSummary[] = [];
  try {
    initialTopics = await listLiveTrends();
  } catch {
    // Gracefully fall back to client fetch if DB is unreachable during SSR
  }

  return <DeskWorkspace initialTopics={initialTopics} />;
}
