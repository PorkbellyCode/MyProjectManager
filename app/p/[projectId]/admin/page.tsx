import { Suspense } from "react";
import { redirect } from "next/navigation";
import { requireAdminPage } from "@/lib/projects/admin-page";
import { SectionSkeleton } from "./section-skeleton";

// 예전 주소(?tab=domain|agents|settings)도 받아서 새 섹션 경로로 보낸다.
const LEGACY: Record<string, string> = { domain: "domain", agents: "agents", settings: "members" };

export default function AdminIndex({ params, searchParams }: PageProps<"/p/[projectId]/admin">) {
  return (
    <Suspense fallback={<SectionSkeleton />}>
      <Redirect params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Redirect({ params, searchParams }: Pick<PageProps<"/p/[projectId]/admin">, "params" | "searchParams">): Promise<never> {
  const { projectId, access } = await requireAdminPage(params, "any");
  const tab = (await searchParams).tab;
  const wanted = LEGACY[typeof tab === "string" ? tab : ""] ?? "domain";
  // 예전 주소가 가리키는 섹션에 못 들어가면 들어갈 수 있는 첫 섹션으로 보낸다.
  const target = (access.sections as string[]).includes(wanted) ? wanted : access.sections[0];
  redirect(`/p/${projectId}/admin/${target}`);
}
