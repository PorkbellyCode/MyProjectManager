"use client";

import { useOptimistic } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  createGroupAction,
  deleteGroupAction,
  setGroupMembershipAction,
  updateGroupAction,
} from "@/app/p/[projectId]/admin/actions";
import { groupFormSchema, type GroupFormValues } from "@/app/p/[projectId]/admin/schemas";
import { useTicketAction } from "@/components/ticket/use-ticket-action";
import type { AdminGroup, AdminMember } from "@/lib/projects/admin";
import { SectionHeader } from "@/app/p/[projectId]/admin/section-header";
import { ROLE_LABEL } from "./member-table";
import { GroupPicker } from "./group-picker";

function GroupFields({ form, idPrefix }: { form: ReturnType<typeof useForm<GroupFormValues>>; idPrefix: string }) {
  const { errors } = form.formState;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${idPrefix}-name`}>그룹 이름</Label>
        <Input id={`${idPrefix}-name`} placeholder="예: 프론트엔드" aria-invalid={!!errors.name} {...form.register("name")} />
        {errors.name && <p className="text-sm text-destructive">{errors.name.message}</p>}
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor={`${idPrefix}-tags`}>레포 태그 (쉼표로 구분)</Label>
        <Textarea id={`${idPrefix}-tags`} rows={2} placeholder="예: app/admin/, web, ui" className="min-h-10 resize-y font-mono text-[13px]" {...form.register("repoTags")} />
      </div>
      <div className="flex flex-col gap-2 sm:col-span-2">
        <Label htmlFor={`${idPrefix}-scope`}>담당 범위</Label>
        <Input id={`${idPrefix}-scope`} placeholder="예: 화면, 입력, 표시" aria-invalid={!!errors.scopeDescription} {...form.register("scopeDescription")} />
        {errors.scopeDescription && <p className="text-sm text-destructive">{errors.scopeDescription.message}</p>}
      </div>
    </div>
  );
}

function GroupCard({ projectId, group, staff }: { projectId: string; group: AdminGroup; staff: AdminMember[] }) {
  const { execute, pending, error } = useTicketAction();
  // 그룹원은 고를 때마다 바로 저장한다. 저장하는 동안 먼저 보여 주고, 실패하면 서버 값으로 돌아간다.
  const [memberIds, changeMember] = useOptimistic(group.memberIds, (cur: string[], c: { userId: string; on: boolean }) =>
    c.on ? [...new Set([...cur, c.userId])] : cur.filter((x) => x !== c.userId),
  );
  const form = useForm<GroupFormValues>({
    resolver: zodResolver(groupFormSchema),
    defaultValues: { name: group.name, scopeDescription: group.scopeDescription, repoTags: group.repoTags.join(", ") },
  });
  const toggle = (userId: string, on: boolean) => {
    const name = staff.find((m) => m.userId === userId)?.name ?? "멤버";
    void execute(
      async () => {
        changeMember({ userId, on });
        return setGroupMembershipAction(projectId, { groupId: group.id, userId, on });
      },
      { success: on ? `${name}님을 그룹원으로 넣었어요.` : `${name}님을 그룹에서 뺐어요.` },
    );
  };
  // 그룹원 수는 지금 후보(개발자·리드) 중 소속인 사람만 센다.
  const count = memberIds.filter((id) => staff.some((m) => m.userId === id)).length;

  return (
    <section aria-label={`그룹 ${group.name}`} className="flex flex-col gap-4 rounded-[14px] border border-line bg-surface p-5">
      <form
        noValidate
        onSubmit={form.handleSubmit((v) => void execute(() => updateGroupAction(projectId, { ...v, groupId: group.id }), { success: "그룹을 저장했어요." }))}
        className="flex flex-col gap-4"
      >
        <GroupFields form={form} idPrefix={`g-${group.id}`} />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={pending || !form.formState.isDirty}>
            그룹 저장
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            onClick={() => {
              if (window.confirm(`"${group.name}" 그룹을 지울까요? 이 그룹 큐에서 기다리던 티켓은 리드 큐로 옮겨져요.`))
                void execute(() => deleteGroupAction(projectId, { groupId: group.id }), { success: "그룹을 지웠어요." });
            }}
          >
            <Trash2 aria-hidden="true" />
            삭제
          </Button>
        </div>
      </form>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <p className="inline-flex items-center gap-1.5 text-sm" data-testid="group-member-count">
          <Users className="size-4 text-faint" aria-hidden />
          그룹원 {count}명
        </p>
        <GroupPicker
          label={`${group.name} 그룹원 편집`}
          searchLabel="멤버 검색"
          empty="개발자나 리드가 없어요."
          options={staff.map((m) => ({ id: m.userId, label: m.name, sub: `${ROLE_LABEL[m.role]} · ${m.email}` }))}
          selected={memberIds}
          onToggle={toggle}
          triggerClassName="h-8 rounded-md border-solid px-3 text-sm text-text pointer-coarse:h-11"
        >
          그룹원 편집
        </GroupPicker>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}

export function GroupsSection({ projectId, groups, members }: { projectId: string; groups: AdminGroup[]; members: AdminMember[] }) {
  const { execute, pending, error } = useTicketAction();
  const staff = members.filter((m) => m.role !== "requester");
  const form = useForm<GroupFormValues>({ resolver: zodResolver(groupFormSchema), defaultValues: { name: "", scopeDescription: "", repoTags: "" } });

  return (
    <section aria-labelledby="sec-groups" id="groups" className="flex scroll-mt-24 flex-col gap-4">
      <SectionHeader
        level="h3"
        id="sec-groups"
        title="그룹"
        description="그룹은 티켓을 받는 큐예요. 그룹원은 개발자나 리드만 될 수 있고, 요청자로 바꾸면 그룹에서 빠져요. 멤버 표에서도 바꿀 수 있어요."
      />
      {groups.map((g) => (
        <GroupCard key={`${g.id}:${g.name}:${g.scopeDescription}:${g.repoTags.join()}`} projectId={projectId} group={g} staff={staff} />
      ))}
      <form
        noValidate
        aria-label="새 그룹"
        onSubmit={form.handleSubmit(async (v) => {
          const ok = await execute(() => createGroupAction(projectId, v), { success: "그룹을 만들었어요." });
          if (ok) form.reset();
        })}
        className="flex flex-col gap-4 rounded-[14px] border border-dashed border-line bg-surface p-5"
      >
        <h4 className="text-sm font-medium">새 그룹</h4>
        <GroupFields form={form} idPrefix="new-group" />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div>
          <Button type="submit" disabled={pending}>
            <Plus aria-hidden="true" />
            그룹 만들기
          </Button>
        </div>
      </form>
    </section>
  );
}
