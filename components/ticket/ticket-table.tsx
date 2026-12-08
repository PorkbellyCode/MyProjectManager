"use client";

import { useRef, useTransition } from "react";
import Link from "next/link";
import { useQueryStates } from "nuqs";
import { createColumnHelper, tableFeatures, useTable } from "@tanstack/react-table";
import { ArrowDown, Loader2, X } from "lucide-react";
import type { TicketRow } from "@/lib/tickets/list";
import type { TargetOptions } from "@/lib/tickets/detail";
import { formatStamp } from "@/lib/datetime";
import { CATEGORY_LABEL, STATUS_LABEL, ticketRef, URGENCY_LABEL, URGENCY_LEVEL } from "@/lib/tickets/labels";
import { BADGE_LABEL, FILTER_URGENCIES, LIST_CAP, listParsers, statusOptions, VIEW_HINT, VIEW_LABEL, type TicketBadge, type TicketView } from "@/lib/tickets/views";
import { listStagger } from "@/lib/motion";
import { josa } from "@/lib/ko";
import { cn } from "@/lib/utils";
import { StatusText } from "./status-badge";
import { UrgencyBars } from "./urgency-bars";
import { RememberListQuery } from "./back-to-list";
import { GroupFilter, PersonFilter } from "./list-filters";

type Props = {
  projectId: string;
  directory: TargetOptions;
  hasMyGroups: boolean;
  view: TicketView;
  views: TicketView[];
  counts: Partial<Record<TicketView, number>>;
  rows: TicketRow[];
  total: number;
};

const features = tableFeatures({});
const helper = createColumnHelper<typeof features, TicketRow>();

/** 열 정의(모듈 범위에 두어 렌더마다 새로 만들지 않는다). 셀 모양은 아래 renderCell이 정한다. */
const columns = helper.columns([
  helper.accessor("number", { id: "number", header: "번호" }),
  helper.accessor("title", { id: "title", header: "제목" }),
  helper.accessor("authorName", { id: "author", header: "요청자" }),
  helper.accessor("createdAt", { id: "created", header: "등록일" }),
  helper.accessor("category", { id: "category", header: "카테고리" }),
  helper.accessor("urgency", { id: "urgency", header: "긴급도" }),
  helper.accessor("status", { id: "status", header: "상태" }),
  helper.accessor("assigneeName", { id: "assignee", header: "담당자" }),
]);

/**
 * 좁은 화면에서는 덜 중요한 열을 숨기고, 숨긴 값은 제목 칸의 둘째 줄이 대신 보여 준다.
 * md 미만은 표 대신 카드처럼 보인다: 한 줄에 번호·상태, 다음 줄에 제목과 요약(긴급도·요청자·등록일·담당).
 */
const COL_CLASS: Record<string, string> = {
  number: "w-[72px] whitespace-nowrap max-md:block max-md:col-start-1 max-md:row-start-1",
  title: "min-w-[240px] max-md:block max-md:col-span-2 max-md:row-start-2 max-md:min-w-0 max-md:pt-1.5!",
  author: "w-[110px] max-md:hidden",
  created: "hidden lg:table-cell w-[112px] whitespace-nowrap",
  category: "hidden xl:table-cell w-[96px]",
  urgency: "w-[92px] whitespace-nowrap max-md:hidden",
  status: "w-[120px] whitespace-nowrap max-md:block max-md:w-auto max-md:col-start-2 max-md:row-start-1 max-md:justify-self-end",
  assignee: "w-[130px] max-md:hidden",
};
/** md 미만에서 표의 줄·칸을 카드 격자로 바꾸는 클래스. */
const CARD_ROW = "max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:gap-x-3 max-md:px-5 max-md:py-4";
const CARD_CELL = "max-md:p-0!";

const BADGE_TONE: Record<TicketBadge, string> = {
  todo: "border-brand/40 bg-brand/10 text-text",
  confirm: "border-amber-500/40 bg-amber-500/10 text-text",
  request: "border-line text-muted-text",
};

function Badge({ badge }: { badge: TicketBadge }) {
  return <span className={cn("inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium", BADGE_TONE[badge])}>{BADGE_LABEL[badge]}</span>;
}

/** 담당 칸: 첫 줄은 담당자 이름(없으면 흐린 "미배정"), 둘째 줄은 흐린 담당 그룹. */
function AssigneeText({ r }: { r: TicketRow }) {
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className={cn("truncate text-sm", !r.assigneeName && "text-faint")}>{r.assigneeName ?? "미배정"}</span>
      {r.groupName && <span className="truncate text-xs text-faint">{r.assigneeName ? r.groupName : `${r.groupName} 그룹`}</span>}
    </span>
  );
}

/** 모바일 요약 줄의 담당: "프론트", "프론트 그룹 · 미배정", "미배정". */
function assigneeSummary(r: TicketRow): string {
  if (r.assigneeName) return r.assigneeName;
  return r.groupName ? `${r.groupName} 그룹 · 미배정` : "미배정";
}

function renderCell(id: string, r: TicketRow, projectId: string) {
  switch (id) {
    case "number":
      return <span className="font-mono text-xs text-faint">{ticketRef(r.number)}</span>;
    case "title":
      return (
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className="flex min-w-0 items-start gap-2">
            {r.badge && <Badge badge={r.badge} />}
            <Link
              href={`/p/${projectId}/tickets/${r.id}`}
              className="text-[15px] font-medium leading-[1.45] text-text no-underline outline-none [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] focus-visible:after:rounded-[10px] focus-visible:after:ring-[3px] focus-visible:after:ring-ring/40"
            >
              {r.title}
            </Link>
          </span>
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-text md:hidden">
            <span className="inline-flex items-center gap-1.5" title={`긴급도 ${URGENCY_LABEL[r.urgency]}`}>
              <UrgencyBars level={URGENCY_LEVEL[r.urgency]} className="h-3" />
              {URGENCY_LABEL[r.urgency]}
            </span>
            <span>{r.authorName}</span>
            <span>{formatStamp(r.createdAt)}</span>
            <span>
              <span className="sr-only">담당 </span>
              {assigneeSummary(r)}
            </span>
          </span>
          <span className="hidden text-xs text-muted-text md:max-xl:inline">{CATEGORY_LABEL[r.category]}</span>
        </div>
      );
    case "author":
      return <span className="block truncate text-sm text-muted-text">{r.authorName}</span>;
    case "created":
      return <span className="font-mono text-xs text-muted-text">{formatStamp(r.createdAt)}</span>;
    case "category":
      return <span className="text-sm text-muted-text">{CATEGORY_LABEL[r.category]}</span>;
    case "urgency":
      return (
        <span className="inline-flex items-center gap-2 text-sm text-text" title={`긴급도 ${URGENCY_LABEL[r.urgency]}`}>
          <UrgencyBars level={URGENCY_LEVEL[r.urgency]} />
          <span className="text-muted-text">{URGENCY_LABEL[r.urgency]}</span>
        </span>
      );
    case "status":
      return <StatusText status={r.status} className="text-sm" />;
    case "assignee":
      return <AssigneeText r={r} />;
  }
  return null;
}

/**
 * 티켓 목록: 탭(내 티켓·전체·AI 검토) + 긴급도·상태 칩 + 그룹·담당자·요청자 필터 + 표(TanStack Table, 서버가 거른 행).
 * 탭·필터는 nuqs로 URL에 남아 새로고침해도 유지되고, 바꾸면 서버가 다시 거른다(shallow: false).
 */
export function TicketTable({ projectId, directory, hasMyGroups, view, views, counts, rows, total }: Props) {
  const [pending, startTransition] = useTransition();
  const [params, setParams] = useQueryStates(listParsers, { shallow: false, startTransition, history: "replace" });
  const active = params.view && views.includes(params.view) ? params.view : view;
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const table = useTable({ features, columns, data: rows });

  const toggle = <T extends string>(key: "urgency" | "status", list: readonly T[], value: T) => {
    const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
    void setParams({ [key]: next.length ? next : null });
  };
  const filtered = params.urgency.length > 0 || params.status.length > 0 || params.group.length > 0 || !!params.assignee || !!params.requester;
  const statuses = statusOptions(active);

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const to = e.key === "Home" ? 0 : e.key === "End" ? views.length - 1 : d ? (i + d + views.length) % views.length : -1;
    if (to < 0) return;
    e.preventDefault();
    tabRefs.current[to]?.focus();
    void setParams({ view: views[to], status: null });
  };

  return (
    <div className="flex flex-col gap-6">
      <RememberListQuery projectId={projectId} />
      <div className="flex flex-col gap-4">
        <div role="tablist" aria-label="보기" className="flex flex-wrap gap-1.5">
          {views.map((v, i) => {
            const selected = v === active;
            return (
              <button
                key={v}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`tab-${v}`}
                aria-selected={selected}
                aria-controls="ticket-panel"
                tabIndex={selected ? 0 : -1}
                title={VIEW_HINT[v]}
                onKeyDown={(e) => onTabKey(e, i)}
                onClick={() => void setParams({ view: v, status: null })}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] pointer-coarse:min-h-11 pointer-coarse:px-4 transition-[transform,background-color,color,border-color] duration-[120ms] hover:-translate-y-px focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
                  selected ? "border-text bg-text text-bg" : "border-line text-muted-text hover:bg-sunken",
                )}
              >
                {VIEW_LABEL[v]}
                <span className={cn("font-mono text-xs", selected ? "text-bg/70" : "text-faint")}>{counts[v] ?? 0}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <FilterGroup
            label="긴급도"
            options={FILTER_URGENCIES.map((u) => ({
              value: u,
              label: URGENCY_LABEL[u],
              icon: <UrgencyBars level={URGENCY_LEVEL[u]} className="h-3" />,
            }))}
            selected={params.urgency}
            onToggle={(u) => toggle("urgency", params.urgency, u)}
          />
          <FilterGroup
            label="상태"
            options={statuses.map((s) => ({ value: s, label: STATUS_LABEL[s] }))}
            selected={params.status.filter((s) => statuses.includes(s))}
            onToggle={(s) => toggle("status", params.status, s)}
          />
          <div role="group" aria-label="그룹·사람 필터" className="flex flex-wrap items-center gap-1.5">
            <GroupFilter value={params.group} onChange={(g) => void setParams({ group: g.length ? g : null })} groups={directory.groups} hasMyGroups={hasMyGroups} />
            <PersonFilter label="담당자" noneOption value={params.assignee} onChange={(id) => void setParams({ assignee: id })} people={directory.people.filter((p) => p.role !== "requester")} />
            <PersonFilter label="요청자" value={params.requester} onChange={(id) => void setParams({ requester: id })} people={directory.people} />
          </div>
          {filtered && (
            <button
              type="button"
              onClick={() => void setParams({ urgency: null, status: null, group: null, assignee: null, requester: null })}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] text-muted-text pointer-coarse:min-h-11 transition-colors hover:bg-sunken hover:text-text"
            >
              <X className="size-3.5" aria-hidden />
              필터 지우기
            </button>
          )}
        </div>
      </div>

      <div
        id="ticket-panel"
        role="tabpanel"
        aria-labelledby={`tab-${active}`}
        aria-busy={pending}
        className={cn("transition-opacity duration-200", pending && "opacity-60")}
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[13px] text-muted-text">
          <p aria-live="polite" className="inline-flex items-center gap-2">
            {pending ? (
              <>
                <Loader2 className="size-3.5 animate-spin text-brand" aria-hidden="true" />
                목록을 불러오는 중이에요
              </>
            ) : (
              <span>{countText(VIEW_LABEL[view], counts[view] ?? total, total, filtered)}</span>
            )}
          </p>
          {rows.length > 1 && (
            <p className="inline-flex items-center gap-1 text-faint">
              <ArrowDown className="size-3" aria-hidden="true" />
              {active === "mine" ? "할 일·확인 필요 먼저, 그다음 긴급도·최근 변경 순" : "긴급도 높은 순, 같으면 최근 변경 순"}
            </p>
          )}
        </div>
        {rows.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-[14px] border border-dashed border-line bg-surface px-6 py-16 text-center">
            <p className="text-[15px] font-medium">{filtered ? "조건에 맞는 티켓이 없어요" : `${josa(VIEW_LABEL[view], "이/가")} 비어 있어요`}</p>
            <p className="max-w-sm text-sm text-muted-text">{filtered ? "필터를 줄여 보세요." : VIEW_HINT[view]}</p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-[14px] border border-line bg-surface">
            <table aria-label="티켓 목록" className="w-full border-collapse text-left max-md:block">
              <thead className="max-md:hidden">
                {table.getHeaderGroups().map((g) => (
                  <tr key={g.id} className="border-b border-line">
                    {g.headers.map((h) => (
                      <th
                        key={h.id}
                        scope="col"
                        aria-sort={h.column.id === "urgency" ? "descending" : undefined}
                        className={cn("px-4 py-3 text-xs font-medium text-faint first:pl-6 last:pr-6", COL_CLASS[h.column.id])}
                      >
                        {h.isPlaceholder ? null : (
                          <span className="inline-flex items-center gap-1">
                            <table.FlexRender header={h} />
                            {h.column.id === "urgency" && <ArrowDown className="size-3" aria-hidden="true" />}
                          </span>
                        )}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="max-md:block">
                {table.getRowModel().rows.map((row, i) => (
                  <tr
                    key={row.id}
                    className={cn("rise relative border-b border-line transition-colors duration-150 last:border-b-0 hover:bg-sunken/60", CARD_ROW)}
                    style={listStagger(i, 0.03)}
                  >
                    {row.getAllCells().map((cell) => (
                      <td key={cell.id} className={cn("px-4 py-4 align-top first:pl-6 last:pr-6", CARD_CELL, COL_CLASS[cell.column.id])}>
                        {renderCell(cell.column.id, row.original, projectId)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {total > rows.length && (
          <p className="mt-3 text-[13px] text-muted-text">
            {total}건 중 긴급도·최근 순으로 {LIST_CAP}건만 보여요. 필터로 좁혀 보세요.
          </p>
        )}
      </div>
    </div>
  );
}

/** 목록 위 개수 한 줄. 필터를 걸면 "전체 7건 중 2건", 아니면 "전체 7건". */
function countText(label: string, viewTotal: number, shown: number, filtered: boolean): string {
  if (filtered && shown <= viewTotal) return `${label} ${viewTotal}건 중 ${shown}건`;
  return `${label} ${shown}건`;
}

function FilterGroup<T extends string>({
  label,
  options,
  selected,
  onToggle,
}: {
  label: string;
  options: { value: T; label: string; icon?: React.ReactNode }[];
  selected: readonly T[];
  onToggle: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <span aria-hidden className="mr-1 text-xs text-faint">
        {label}
      </span>
      {options.map((o) => {
        const on = selected.includes(o.value);
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(o.value)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] pointer-coarse:min-h-11 pointer-coarse:px-3.5 transition-[transform,background-color,border-color,color] duration-[120ms] hover:-translate-y-px focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
              on ? "border-brand bg-brand/10 text-text" : "border-line text-muted-text hover:bg-sunken",
            )}
          >
            {o.icon}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
