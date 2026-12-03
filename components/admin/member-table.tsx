"use client";

import { useMemo, useOptimistic, useState, useSyncExternalStore } from "react";
import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  tableFeatures,
  useTable,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Plus, Search, UserMinus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { changeMemberRoleAction, removeMemberAction, setGroupMembershipAction, setPermissionAction } from "@/app/p/[projectId]/admin/actions";
import { useTicketAction } from "@/components/ticket/use-ticket-action";
import type { AdminGroup, AdminMember } from "@/lib/projects/admin";
import type { MemberRole } from "@/lib/auth-roles";
import { PERMISSION_LABEL, PERMISSIONS, type Permission } from "@/lib/permission-keys";
import { cn } from "@/lib/utils";
import { GroupPicker } from "./group-picker";

export type MemberTableRow = AdminMember & { groupIds: string[]; permissions: Permission[] };

export const ROLE_LABEL: Record<MemberRole, string> = { requester: "요청자", developer: "개발자", lead: "리드" };
export const ROLES: MemberRole[] = ["requester", "developer", "lead"];
const ROLE_RANK: Record<MemberRole, number> = { lead: 0, developer: 1, requester: 2 };

/** 표 머리의 권한 칸 이름(짧게). 체크칸의 접근 가능한 이름은 PERMISSION_LABEL(긴 이름)을 쓴다. */
const PERMISSION_HEAD: Record<Permission, string> = {
  "agents.manage": "에이전트 관리",
  "domain.edit": "도메인 지식",
  "members.manage": "멤버·그룹",
  "tickets.triage": "티켓 분류",
};
const TRIAGE_REQUESTER_HINT = "요청자에게는 티켓 분류 권한을 줄 수 없어요";

export const selectClass =
  "h-9 rounded-lg border border-line bg-surface px-2.5 text-sm outline-none pointer-coarse:h-11 focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50";

const subscribeNothing = () => () => {};

const features = tableFeatures({ rowSortingFeature, sortedRowModel: createSortedRowModel() });
const helper = createColumnHelper<typeof features, MemberTableRow>();

const baseColumns = [
  helper.accessor("name", {
    id: "name",
    header: "이름",
    sortFn: (a, b) => a.original.name.localeCompare(b.original.name, "ko"),
  }),
  helper.accessor("email", { id: "email", header: "이메일", enableSorting: false }),
  helper.accessor("role", {
    id: "role",
    header: "역할",
    sortFn: (a, b) => ROLE_RANK[a.original.role] - ROLE_RANK[b.original.role],
  }),
  helper.display({ id: "groups", header: "그룹" }),
  ...PERMISSIONS.map((p) => helper.display({ id: p, header: PERMISSION_HEAD[p] })),
];
const columnsForMember = helper.columns(baseColumns);
const columnsForLead = helper.columns([...baseColumns, helper.display({ id: "remove", header: "제외" })]);

/** 관리자 본문 폭(max-w-4xl)에 다 들어가도록 좁게 잡는다. 권한 칸 머리는 두 줄로 접힌다. 더 좁으면 표가 옆으로 스크롤된다. */
const PERM_COL = "w-[76px] text-center leading-tight";
const COL_CLASS: Record<string, string> = {
  name: "sticky left-0 z-[1] min-w-[120px] max-w-[170px] bg-surface shadow-[inset_-1px_0_0_var(--line)]",
  email: "min-w-[150px] max-w-[190px]",
  role: "w-[100px] whitespace-nowrap",
  groups: "min-w-[170px]",
  "agents.manage": PERM_COL,
  "domain.edit": PERM_COL,
  "members.manage": PERM_COL,
  "tickets.triage": PERM_COL,
  remove: "w-[56px] text-center",
};

type Ctx = { projectId: string; groups: AdminGroup[]; currentUserId: string; isLead: boolean };

/**
 * 멤버 관리 표(TanStack Table): 이름·이메일·역할·그룹·권한 4칸·제외가 한 줄에 있다.
 * 바꾸면 바로 저장하고 짧게 알린다. 저장하는 동안은 고른 값을 먼저 보여 주고(useOptimistic), 실패하면 서버 값으로 돌아가며 문구를 띄운다.
 * 역할·권한·제외는 리드만(서버도 다시 막는다), 그룹은 멤버·그룹 관리 권한이 있으면(이 화면에 들어온 사람) 바꿀 수 있다.
 * 좁은 화면에서는 표가 옆으로 스크롤되고 이름 칸은 왼쪽에 고정된다.
 */
export function MemberTable({
  projectId,
  members,
  groups,
  permissions,
  currentUserId,
  isLead,
}: {
  projectId: string;
  members: AdminMember[];
  groups: AdminGroup[];
  permissions: Record<string, Permission[]>;
  currentUserId: string;
  isLead: boolean;
}) {
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<MemberRole | "">("");
  const [groupFilter, setGroupFilter] = useState("");
  const [sorting, setSorting] = useState<SortingState>([]);

  const rows = useMemo<MemberTableRow[]>(
    () =>
      members.map((m) => ({
        ...m,
        groupIds: groups.filter((g) => g.memberIds.includes(m.userId)).map((g) => g.id),
        permissions: permissions[m.userId] ?? [],
      })),
    [members, groups, permissions],
  );
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q)) &&
        (!roleFilter || r.role === roleFilter) &&
        (!groupFilter || (groupFilter === "none" ? r.groupIds.length === 0 : r.groupIds.includes(groupFilter))),
    );
  }, [rows, query, roleFilter, groupFilter]);

  const table = useTable({
    features,
    columns: isLead ? columnsForLead : columnsForMember,
    data: filtered,
    state: { sorting },
    onSortingChange: setSorting,
  });
  const narrowed = filtered.length !== rows.length;
  const ctx: Ctx = { projectId, groups, currentUserId, isLead };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" aria-hidden />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="이름·이메일 검색"
            aria-label="멤버 검색(이름·이메일)"
            className="h-9 pl-8"
          />
        </div>
        <select aria-label="역할 필터" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as MemberRole | "")} className={selectClass}>
          <option value="">모든 역할</option>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        <select aria-label="그룹 필터" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} className={cn(selectClass, "max-w-[180px]")}>
          <option value="">모든 그룹</option>
          <option value="none">그룹 없음</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        {narrowed && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setRoleFilter("");
              setGroupFilter("");
            }}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] text-muted-text pointer-coarse:min-h-11 transition-colors hover:bg-sunken hover:text-text"
          >
            <X className="size-3.5" aria-hidden />
            조건 지우기
          </button>
        )}
        <p aria-live="polite" data-testid="member-count" className="ml-auto text-[13px] text-muted-text">
          {narrowed ? `멤버 ${rows.length}명 중 ${filtered.length}명` : `멤버 ${rows.length}명`}
        </p>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-[14px] border border-dashed border-line bg-surface px-6 py-10 text-center text-sm text-muted-text">조건에 맞는 멤버가 없어요.</div>
      ) : (
        <div className="relative overflow-x-auto rounded-[14px] border border-line bg-surface" data-testid="member-table-scroll">
          <table aria-label="멤버 목록" className="w-full min-w-[860px] border-collapse text-left">
            <thead>
              {table.getHeaderGroups().map((g) => (
                <tr key={g.id} className="border-b border-line">
                  {g.headers.map((h) => {
                    const sortable = h.column.getCanSort();
                    const dir = h.column.getIsSorted();
                    const Icon = dir === "asc" ? ArrowUp : dir === "desc" ? ArrowDown : ArrowUpDown;
                    return (
                      <th
                        key={h.id}
                        scope="col"
                        aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined}
                        className={cn("px-3 py-3 text-xs font-medium text-faint first:pl-5 last:pr-5", COL_CLASS[h.column.id])}
                      >
                        {sortable ? (
                          <button
                            type="button"
                            onClick={h.column.getToggleSortingHandler()}
                            className="inline-flex items-center gap-1 rounded hover:text-text focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                          >
                            <table.FlexRender header={h} />
                            <Icon className={cn("size-3", !dir && "opacity-50")} aria-hidden />
                            <span className="sr-only">{dir === "asc" ? "(오름차순)" : dir === "desc" ? "(내림차순)" : "(정렬)"}</span>
                          </button>
                        ) : (
                          <table.FlexRender header={h} />
                        )}
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <MemberTr key={row.original.userId} m={row.original} columnIds={row.getAllCells().map((c) => c.column.id)} ctx={ctx} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

type PermChange = { p: Permission; on: boolean };
type GroupChange = { groupId: string; on: boolean };

function MemberTr({ m, columnIds, ctx }: { m: MemberTableRow; columnIds: string[]; ctx: Ctx }) {
  const { projectId, groups, currentUserId, isLead } = ctx;
  const self = m.userId === currentUserId;
  const { execute, pending, error } = useTicketAction();
  // 고른 값은 저장하는 동안 먼저 보여 주고, 실패하면(전환이 끝나면) 서버 값으로 돌아간다.
  const [role, setRole] = useOptimistic(m.role);
  const [perms, changePerm] = useOptimistic(m.permissions, (cur: Permission[], c: PermChange) =>
    c.on ? [...new Set([...cur, c.p])] : cur.filter((x) => x !== c.p),
  );
  const [groupIds, changeGroup] = useOptimistic(m.groupIds, (cur: string[], c: GroupChange) =>
    c.on ? [...new Set([...cur, c.groupId])] : cur.filter((x) => x !== c.groupId),
  );
  // 하이드레이션이 끝나 핸들러가 붙었다는 표시(테스트가 기다린다).
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);

  const toggleGroup = (groupId: string, on: boolean) => {
    const name = groups.find((g) => g.id === groupId)?.name ?? "그룹";
    void execute(
      async () => {
        changeGroup({ groupId, on });
        return setGroupMembershipAction(projectId, { groupId, userId: m.userId, on });
      },
      { success: on ? `${name} 그룹에 넣었어요.` : `${name} 그룹에서 뺐어요.` },
    );
  };
  const togglePerm = (p: Permission, on: boolean) => {
    void execute(
      async () => {
        changePerm({ p, on });
        return setPermissionAction(projectId, { userId: m.userId, permission: p, on });
      },
      { success: on ? `${PERMISSION_LABEL[p]} 권한을 켰어요.` : `${PERMISSION_LABEL[p]} 권한을 껐어요.` },
    );
  };

  const cell = (id: string) => {
    switch (id) {
      case "name":
        return (
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-[15px] font-medium" title={m.name}>
              {m.name}
              {self && <span className="ml-1.5 text-sm font-normal text-faint">(나)</span>}
            </span>
            {error && (
              <span role="alert" className="text-xs text-destructive">
                {error}
              </span>
            )}
          </div>
        );
      case "email":
        return (
          <span className="block max-w-[180px] truncate text-sm text-muted-text" title={m.email}>
            {m.email}
          </span>
        );
      case "role":
        return isLead ? (
          <select
            aria-label={`${m.name} 역할`}
            value={role}
            disabled={self}
            title={self ? "내 역할은 다른 리드가 바꿀 수 있어요" : undefined}
            data-hydrated={hydrated || undefined}
            onChange={(e) => {
              const next = e.target.value as MemberRole;
              void execute(
                async () => {
                  setRole(next);
                  return changeMemberRoleAction(projectId, { userId: m.userId, role: next });
                },
                { success: "역할을 바꿨어요." },
              );
            }}
            className={selectClass}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-muted-text">{ROLE_LABEL[m.role]}</span>
        );
      case "groups": {
        if (role === "requester") return <span className="text-sm text-faint" title="요청자는 그룹에 넣을 수 없어요">—</span>;
        const mine = groups.filter((g) => groupIds.includes(g.id));
        return (
          <ul aria-label={`${m.name} 그룹`} className="flex flex-wrap items-center gap-1.5">
            {mine.map((g) => (
              <li key={g.id} className="inline-flex items-center gap-0.5 rounded-full border border-line bg-sunken/60 py-0.5 pr-1 pl-2.5 text-[13px]">
                {g.name}
                <button
                  type="button"
                  aria-label={`${m.name}님을 ${g.name} 그룹에서 빼기`}
                  title={`${g.name} 그룹에서 빼기`}
                  onClick={() => toggleGroup(g.id, false)}
                  className="grid size-5 place-items-center rounded-full text-faint pointer-coarse:size-8 hover:bg-sunken hover:text-text focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </li>
            ))}
            <li>
              <GroupPicker
                label={`${m.name} 그룹 고르기`}
                searchLabel="그룹 검색"
                empty="아직 그룹이 없어요. 아래에서 만들어 주세요."
                options={groups.map((g) => ({ id: g.id, label: g.name, sub: g.scopeDescription || undefined }))}
                selected={groupIds}
                onToggle={toggleGroup}
                triggerClassName={cn("h-6 px-1.5 pointer-coarse:h-9 pointer-coarse:px-2.5", mine.length === 0 && "px-2.5")}
              >
                <Plus className="size-3.5" aria-hidden />
                {mine.length === 0 && <span>그룹</span>}
              </GroupPicker>
            </li>
          </ul>
        );
      }
      case "remove":
        return (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={pending || self}
            aria-label={`${m.name}님을 프로젝트에서 제외`}
            title={self ? "나는 제외할 수 없어요" : `${m.name}님을 프로젝트에서 제외`}
            className="pointer-coarse:size-11"
            onClick={() => {
              if (window.confirm(`${m.name}님을 프로젝트에서 제외할까요? 맡고 있던 티켓은 담당자 없이 다시 큐로 돌아가요.`))
                void execute(() => removeMemberAction(projectId, { userId: m.userId }), { success: "프로젝트에서 제외했어요." });
            }}
          >
            <UserMinus aria-hidden="true" />
          </Button>
        );
    }
    const p = id as Permission;
    const has = perms.includes(p);
    if (!isLead) {
      return has ? (
        <span title={`${PERMISSION_LABEL[p]} 있음`}>
          <Check className="mx-auto size-4 text-brand" aria-hidden />
          <span className="sr-only">있음</span>
        </span>
      ) : (
        <span className="text-faint">
          <span aria-hidden>—</span>
          <span className="sr-only">없음</span>
        </span>
      );
    }
    const blocked = p === "tickets.triage" && role === "requester" && !has;
    const hint = self ? "내 권한은 바꿀 수 없어요" : blocked ? TRIAGE_REQUESTER_HINT : PERMISSION_LABEL[p];
    return (
      <span className="inline-grid place-items-center" title={hint}>
        <input
          type="checkbox"
          aria-label={`${m.name} ${PERMISSION_LABEL[p]}`}
          aria-describedby={blocked ? `triage-hint-${m.userId}` : undefined}
          checked={has}
          disabled={self || blocked}
          onChange={(e) => togglePerm(p, e.target.checked)}
          className="size-4 cursor-pointer accent-[var(--brand)] pointer-coarse:size-6 disabled:cursor-not-allowed disabled:opacity-40"
        />
        {blocked && (
          <span id={`triage-hint-${m.userId}`} className="sr-only">
            {TRIAGE_REQUESTER_HINT}
          </span>
        )}
      </span>
    );
  };

  const firstPerm = columnIds.indexOf(PERMISSIONS[0]);
  return (
    <tr data-member={m.email} className="border-b border-line last:border-b-0">
      {columnIds.map((id, i) => {
        const isPerm = (PERMISSIONS as readonly string[]).includes(id);
        if (role === "lead" && isPerm) {
          if (i !== firstPerm) return null;
          return (
            <td key="all" colSpan={PERMISSIONS.length} className="px-3 py-3 text-center align-middle text-sm text-muted-text">
              모든 권한
            </td>
          );
        }
        return (
          <td key={id} className={cn("px-3 py-3 align-middle first:pl-5 last:pr-5", COL_CLASS[id])}>
            {cell(id)}
          </td>
        );
      })}
    </tr>
  );
}
