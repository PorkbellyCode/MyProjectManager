import { Suspense } from "react";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { listAiKeys } from "@/lib/ai/keys";
import { getProjectSummary } from "@/lib/projects/admin";
import { requireAdminPage } from "@/lib/projects/admin-page";
import { SectionSkeleton } from "../section-skeleton";
import { ProjectSettings } from "@/components/admin/project-settings";
import { SectionHeader } from "../section-header";

export const metadata = { title: "프로젝트 설정" };

export default function SettingsPage({ params }: PageProps<"/p/[projectId]/admin/settings">) {
  return (
    <Suspense fallback={<SectionSkeleton />}>
      <SettingsPageBody params={params} />
    </Suspense>
  );
}

async function SettingsPageBody({ params }: { params: PageProps<"/p/[projectId]/admin/settings">["params"] }) {
  const { projectId } = await requireAdminPage(params, "lead");
  const project = await getProjectSummary(db, projectId);
  if (!project) notFound();
  const aiKeys = await listAiKeys(db, projectId);
  return (
    <section aria-labelledby="sec-settings" className="flex flex-col">
      <SectionHeader id="sec-settings" title="프로젝트 설정" description="AI 키, 기본 AI 제공자, 강조색, GitHub 레포 접근, 검색 색인을 정해요." />
      <ProjectSettings projectId={projectId} project={project} aiKeys={aiKeys} searchServiceConnected={!!(env.SEARCH_SERVICE_URL && env.SEARCH_SERVICE_TOKEN)} />
    </section>
  );
}
