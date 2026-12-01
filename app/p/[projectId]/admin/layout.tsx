import { Suspense } from "react";
import { PageFrame } from "@/components/app-shell/page-frame";
import { AdminMenu } from "@/components/admin/admin-menu";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getAdminAccess } from "@/lib/projects/admin-access";
import { isUuid } from "@/lib/tickets/detail";

export const metadata = { title: { template: "%s · 관리자 · MyProjectManager", default: "관리자" } };

/**
 * 관리자 틀: 제목은 요청 시점 데이터 없이 바로 그린다. 섹션 메뉴만 내가 가진 권한으로 걸러(설정은 리드만) 요청 시점에 채우고,
 * 섹션 내용(children)도 요청마다 불러온다. 그동안은 loading.tsx가 자리를 잡는다.
 * 실제 접근 확인은 각 섹션 화면이 한다(requireAdminPage). 메뉴 숨김은 편의일 뿐이다.
 */
export default function AdminLayout({ children, params }: LayoutProps<"/p/[projectId]/admin">) {
  return (
    <PageFrame title="관리자" description="도메인 지식, 에이전트 지시사항, 멤버와 그룹, 프로젝트 설정을 관리해요.">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
        <Suspense fallback={<nav aria-label="관리자 메뉴" aria-busy="true" />}>
          <Menu params={params} />
        </Suspense>
        <div className="min-w-0 max-w-4xl">{children}</div>
      </div>
    </PageFrame>
  );
}

async function Menu({ params }: { params: LayoutProps<"/p/[projectId]/admin">["params"] }) {
  const { projectId } = await params;
  const user = await getSessionUser();
  const access = user && isUuid(projectId) ? await getAdminAccess(db, projectId, user.id) : null;
  return <AdminMenu allowed={access?.sections ?? []} />;
}
