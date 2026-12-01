"use client";

import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Copy, Loader2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cancelInvitationAction, inviteMemberAction } from "@/app/p/[projectId]/admin/actions";
import { inviteSchema } from "@/app/p/[projectId]/admin/schemas";
import { useTicketAction } from "@/components/ticket/use-ticket-action";
import type { AdminGroup, AdminInvitation, AdminMember } from "@/lib/projects/admin";
import type { Permission } from "@/lib/permission-keys";
import { MemberTable, ROLE_LABEL, ROLES, selectClass } from "./member-table";

import { z } from "zod";
import { SectionHeader } from "@/app/p/[projectId]/admin/section-header";

type InviteValues = z.infer<typeof inviteSchema>;

export function MembersSection({
  projectId,
  members,
  invitations,
  groups,
  permissions,
  currentUserId,
  isLead,
}: {
  projectId: string;
  members: AdminMember[];
  invitations: AdminInvitation[];
  groups: AdminGroup[];
  /** 멤버별로 따로 받은 권한 */
  permissions: Record<string, Permission[]>;
  currentUserId: string;
  /** 역할 변경·멤버 제외·리드 초대는 리드 전용이라 리드에게만 보인다(서버도 다시 막는다). */
  isLead: boolean;
}) {
  const { execute, pending, error } = useTicketAction();
  const cancel = useTicketAction();
  const form = useForm<InviteValues>({ resolver: zodResolver(inviteSchema), defaultValues: { email: "", role: "requester" } });
  const { errors } = form.formState;

  const submit = form.handleSubmit(async (v) => {
    const ok = await execute(() => inviteMemberAction(projectId, v), { success: "초대 링크를 만들었어요." });
    if (ok) form.reset({ email: "", role: v.role });
  });

  return (
    <>
      <section aria-labelledby="sec-members" id="members" className="scroll-mt-24">
        <SectionHeader
          level="h3"
          id="sec-members"
          title="멤버"
          description={
            isLead
              ? "역할·그룹·권한을 한 줄에서 바꿔요. 바꾸면 바로 저장돼요. 리드는 모든 권한이 있어요."
              : "그룹 소속을 바꿀 수 있어요. 역할과 권한은 리드가 정해요."
          }
        />
        <MemberTable projectId={projectId} members={members} groups={groups} permissions={permissions} currentUserId={currentUserId} isLead={isLead} />
      </section>

      <section aria-labelledby="sec-invites" id="invites" className="flex scroll-mt-24 flex-col gap-4">
        <SectionHeader level="h3" id="sec-invites" title="초대" description="이메일과 역할을 정하면 초대 링크를 만들어요." />
      <form noValidate onSubmit={submit} className="flex flex-wrap items-end gap-3 rounded-[14px] border border-line bg-surface p-4" aria-label="멤버 초대">
        <div className="flex min-w-[240px] flex-1 flex-col gap-2">
          <Label htmlFor="invite-email">초대할 이메일</Label>
          <Input id="invite-email" type="email" placeholder="name@company.com" autoComplete="off" aria-invalid={!!errors.email} {...form.register("email")} />
          {errors.email && <p className="text-sm text-destructive">{errors.email.message}</p>}
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="invite-role">역할</Label>
          <select id="invite-role" className={`${selectClass} h-10`} {...form.register("role")}>
            {ROLES.filter((r) => isLead || r !== "lead").map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? <Loader2 className="animate-spin" aria-hidden="true" /> : <UserPlus aria-hidden="true" />}
          초대하기
        </Button>
        {error && (
          <p role="alert" className="basis-full text-sm text-destructive">
            {error}
          </p>
        )}
      </form>

      {invitations.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="text-sm font-medium">대기 중인 초대</h4>
          <ul aria-label="대기 중인 초대" className="divide-y divide-line rounded-[14px] border border-line bg-surface">
            {invitations.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px]">
                    {i.email} <span className="text-sm text-muted-text">· {ROLE_LABEL[i.role]}</span>
                  </p>
                  <p className="truncate font-mono text-xs text-muted-text" data-testid="invite-link">
                    /invite/{i.id}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard?.writeText(`${window.location.origin}/invite/${i.id}`);
                    toast.success("링크를 복사했어요.");
                  }}
                >
                  <Copy aria-hidden="true" />
                  링크 복사
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={cancel.pending}
                  onClick={() => void cancel.execute(() => cancelInvitationAction(projectId, { invitationId: i.id }), { success: "초대를 취소했어요." })}
                >
                  취소
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-faint">메일은 보내지 않아요. 링크를 직접 전달해 주세요. 7일 동안 유효해요.</p>
        </div>
      )}
      </section>
    </>
  );
}
