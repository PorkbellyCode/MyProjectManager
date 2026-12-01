import { Suspense } from "react";
import { db } from "@/lib/db";
import { getAdminGroups, getAdminInvitations, getAdminMembers } from "@/lib/projects/admin";
import { requireAdminPage } from "@/lib/projects/admin-page";
import { getProjectPermissions } from "@/lib/permissions";
import { SectionSkeleton } from "../section-skeleton";
import { SectionHeader } from "../section-header";
import { MembersSection } from "@/components/admin/members-section";
import { GroupsSection } from "@/components/admin/groups-section";

export const metadata = { title: "멤버와 그룹" };

export default function MembersPage({ params }: PageProps<"/p/[projectId]/admin/members">) {
  return (
    <Suspense fallback={<SectionSkeleton />}>
      <MembersPageBody params={params} />
    </Suspense>
  );
}

const JUMPS = [
  { href: "#members", label: "멤버" },
  { href: "#invites", label: "초대" },
  { href: "#groups", label: "그룹" },
];

/** 멤버·초대·그룹을 한 화면에. 멤버 표의 그룹 칸과 그룹 카드의 그룹원이 같은 데이터라 액션 뒤 refresh 한 번으로 둘 다 맞게 보인다. */
async function MembersPageBody({ params }: { params: PageProps<"/p/[projectId]/admin/members">["params"] }) {
  const { projectId, userId, access } = await requireAdminPage(params, "members.manage");
  const [members, invitations, groups, permissions] = await Promise.all([
    getAdminMembers(db, projectId),
    getAdminInvitations(db, projectId, access.role),
    getAdminGroups(db, projectId),
    getProjectPermissions(db, projectId),
  ]);
  return (
    <div className="flex flex-col gap-10">
      <div>
        <SectionHeader id="sec-members-groups" title="멤버와 그룹" description="누가 이 프로젝트에 있고, 어떤 그룹으로 일을 나누는지 정해요." />
        <nav aria-label="이 화면 안 이동" className="-mt-3 flex lg:hidden flex-wrap gap-x-4 gap-y-1 text-sm">
          {JUMPS.map((j) => (
            <a key={j.href} href={j.href} className="text-muted-text underline-offset-2 hover:text-text hover:underline">
              {j.label}
            </a>
          ))}
        </nav>
      </div>
      <MembersSection
        projectId={projectId}
        members={members}
        invitations={invitations}
        groups={groups}
        permissions={permissions}
        currentUserId={userId}
        isLead={access.isLead}
      />
      <GroupsSection projectId={projectId} groups={groups} members={members} />
    </div>
  );
}
