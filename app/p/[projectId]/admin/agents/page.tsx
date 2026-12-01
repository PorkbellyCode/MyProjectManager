import { Suspense } from "react";
import { db } from "@/lib/db";
import { listAiKeys } from "@/lib/ai/keys";
import { getAdminAgents } from "@/lib/projects/admin";
import { requireAdminPage } from "@/lib/projects/admin-page";
import { SectionSkeleton } from "../section-skeleton";
import { AgentsPanel } from "@/components/admin/agents-panel";
import { SectionHeader } from "../section-header";

export const metadata = { title: "에이전트" };

export default function AgentsSection({ params }: PageProps<"/p/[projectId]/admin/agents">) {
  return (
    <Suspense fallback={<SectionSkeleton />}>
      <AgentsSectionBody params={params} />
    </Suspense>
  );
}

async function AgentsSectionBody({ params }: { params: PageProps<"/p/[projectId]/admin/agents">["params"] }) {
  const { projectId } = await requireAdminPage(params, "agents.manage");
  const [agents, keys] = await Promise.all([getAdminAgents(db, projectId), listAiKeys(db, projectId)]);
  return (
    <section aria-labelledby="sec-agents">
      <SectionHeader id="sec-agents" title="에이전트" description="에이전트마다 지시사항과 모델을 고치면 새 버전으로 저장돼요." />
      <AgentsPanel projectId={projectId} agents={agents} keyedProviders={keys.map((k) => k.provider)} />
    </section>
  );
}
