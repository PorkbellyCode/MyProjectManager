import Link from "next/link";
import { ChevronRight, ExternalLink } from "lucide-react";
import { formatStamp, formatTime } from "@/lib/datetime";
import { josa } from "@/lib/ko";
import type { TimelineItem } from "@/lib/tickets/timeline";
import { groupTimeline, tokensLabel, type AiReviewGroup } from "@/lib/tickets/timeline-groups";
import type { GroupOption, PersonOption, TicketRefView } from "@/lib/tickets/detail";
import type { Category, CloseReason, ReviewStage, TicketStatus, Urgency, WithdrawKind } from "@/lib/db/schema/tickets";
import type { MemberRole } from "@/lib/auth-roles";
import {
  CATEGORY_LABEL,
  CLOSE_REASON_LABEL,
  STAGE_NAME,
  STATUS_LABEL,
  URGENCY_LABEL,
  WITHDRAW_LABEL,
} from "@/lib/tickets/labels";
import { agentAnchorId, agentRoleName } from "@/lib/agents/role-labels";
import { listStagger } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { aiScopeStyle, providerName } from "@/components/review/ai-frame";
import { AiIcon } from "@/components/review/ai-icon";
import { EvidenceLink, type EvidenceItem } from "@/components/review/evidence";
import { TicketChip } from "./ticket-chip";
import { StatusBadge, TagBadge } from "./status-badge";
import { CommentItem } from "./comment-item";
import { AiReviewFold, HistorySection } from "./timeline-fold";
import { toTarget } from "@/lib/tickets/target-label";

type Ctx = {
  projectId: string;
  repoUrl: string | null;
  people: PersonOption[];
  groups: GroupOption[];
  refs: Record<string, TicketRefView>;
  viewerRole: MemberRole;
  /** 에이전트 관리 화면에 들어갈 수 있나(리드 또는 agents.manage). 이름을 관리자 카드 링크로 바꾼다. */
  canManageAgents: boolean;
  /** Langfuse 주소(설정돼 있을 때만). 리드·개발자에게만 "실행 추적 보기"를 보인다. */
  traceBase: string | null;
};

type Row = {
  key: string;
  at: Date;
  who: React.ReactNode;
  ai: boolean;
  system: boolean;
  provider?: string;
  initial?: string;
  what: React.ReactNode;
  /** 행동 문구 옆의 작은 배지(상태·종결 사유 종류). */
  badge?: React.ReactNode;
  /** 줄 아래 흐린 작은 글씨 한 줄(지시사항 버전·토큰 같은 메타). */
  meta?: string;
  /** 이벤트에 딸린 메모(종결 사유·철회 사유·이관 메모). 말풍선이 아니라 줄 아래 `라벨: 내용`으로 그린다. */
  note?: { label: string; text: string };
  body?: React.ReactNode;
  trace?: string | null;
};


const ROLE_NAME: Record<string, string> = {
  resolver: "검토",
  lead: "인터뷰",
  recommender: "대상 추천",
  summarizer: "AI 검토 결과",
  repo: "레포 분석",
};

/** 단계가 끝난 줄(stageReady 이벤트의 `to.reviewStage`). 단계를 모르는 과거 이벤트는 일반 문구를 쓴다. */
const STAGE_READY_TEXT: Record<string, string> = {
  dedup: "중복 후보를 확인해 주세요",
  resolve: "AI 확인 결과가 나왔어요",
  interview: "AI 질문이 준비됐어요",
  recommend: "제출 준비가 됐어요",
};

/** 이벤트 from/to의 대상 이름. 지금 형식(targetGroupId + assigneeId)과 옛 형식(targetUserId)을 다 읽는다. */
function targetName(to: Record<string, unknown> | null | undefined, ctx: Ctx): string {
  const userId = (to?.assigneeId ?? to?.targetUserId) as string | null | undefined;
  const groupId = to?.targetGroupId as string | null | undefined;
  const parts = [
    groupId && `${ctx.groups.find((g) => g.id === groupId)?.name ?? "삭제된 그룹"} 그룹`,
    userId && (ctx.people.find((p) => p.id === userId)?.name ?? "알 수 없는 사람"),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "미배정";
}

function recTargetName(t: unknown, ctx: Ctx): string {
  const x = toTarget(t);
  return targetName({ targetGroupId: x.groupId, assigneeId: x.userId }, ctx);
}

function eventRow(item: TimelineItem, ctx: Ctx): Row | null {
  const d = item.data as { id: string; type: string; from: Record<string, unknown> | null; to: Record<string, unknown> | null; reason: string | null };
  const to = d.to ?? {};
  const from = d.from ?? {};
  const base = {
    key: d.id,
    at: item.at,
    who: item.actor.kind === "ai" ? (providerName(item.actor.provider) ?? "AI") : item.actor.kind === "system" ? "시스템" : (item.actor.name ?? "알 수 없음"),
    ai: item.actor.kind === "ai",
    system: item.actor.kind === "system",
    provider: item.actor.provider,
    initial: item.actor.name?.slice(0, 1),
  };
  const reason = d.reason?.trim() ? { label: "사유", text: d.reason } : undefined;
  const row = (what: React.ReactNode, extra: Partial<Pick<Row, "badge" | "note" | "body">> = {}): Row => ({ ...base, what, ...extra });
  switch (d.type) {
    case "review_stage_changed":
    case "commented":
      return null; // 단계는 진행 표시가, 댓글은 댓글 항목이 보여 준다.
    case "created":
      return row("티켓을 작성했어요");
    case "requestReview":
      return row("AI 검토를 요청했어요");
    case "stageReady":
      return row(STAGE_READY_TEXT[to.reviewStage as string] ?? "AI 검토가 다음 단계로 넘어갔어요");
    case "stageFailed":
      return row("AI 검토가 실패했어요");
    case "continueReview":
      return row("검토를 이어 가요");
    case "withdraw":
      return row("철회했어요", { badge: <TagBadge>{WITHDRAW_LABEL[to.withdrawKind as WithdrawKind] ?? "AI 해소"}</TagBadge> });
    case "expire":
      return row(d.reason?.trim() || "답변이 없어 자동으로 끝냈어요", { badge: statusBadge("expired") });
    case "submit":
      return row(`제출했어요 → ${targetName(to, ctx)}`, { badge: statusBadge(to.status) });
    case "accept":
      return row("수락했어요");
    case "claim":
      return row("가져갔어요");
    case "assignTarget":
      return row(`담당을 정했어요 → ${targetName(to, ctx)}`);
    case "transfer":
      return row(`이관했어요 → ${targetName(to, ctx)}`, { note: reason && { label: "메모", text: reason.text } });
    case "hold":
      return row("보류했어요", { note: reason });
    case "resume":
      return row("다시 진행해요");
    case "resolve": {
      const refs = (to.linkedRefs as string[] | undefined) ?? [];
      return row("처리 완료했어요", {
        body: refs.length ? (
          <ul className="flex flex-wrap gap-2">
            {refs.map((r) => (
              <li key={r}>
                <EvidenceLink item={{ ref: r }} projectId={ctx.projectId} repoUrl={ctx.repoUrl} refs={ctx.refs} />
              </li>
            ))}
          </ul>
        ) : undefined,
      });
    }
    case "confirmFixed":
      return row("해결됐다고 확인했어요");
    case "reopen":
      return row("아직이라고 다시 열었어요", { note: reason });
    case "close": {
      const why = CLOSE_REASON_LABEL[to.closeReason as CloseReason] ?? "종결";
      const note = (to.closeNote as string | null) ?? null;
      return row("종결했어요", { badge: <TagBadge>{why}</TagBadge>, note: note?.trim() ? { label: "사유", text: note } : undefined });
    }
    case "reopenClosed":
      return row("종결된 티켓을 다시 열었어요", { note: reason });
    case "urgency_changed":
      return row(`긴급도를 ${URGENCY_LABEL[from.urgency as Urgency] ?? "?"} → ${josa(URGENCY_LABEL[to.urgency as Urgency] ?? "?", "으로/로")} 바꿨어요`);
    case "summary_edited":
      return row("AI 검토 결과가 고쳐졌어요(이전 기능)");
    case "ticket_edited": {
      const summary = editSummary(from, to, ctx);
      return row("수정했어요", { body: summary ? <p>{summary}</p> : undefined });
    }
    case "rereview_requested":
      return row("AI 다시 검토를 요청했어요");
    case "target_recommendation": {
      const rec = recTargetName((from as { target?: unknown }).target ?? null, ctx);
      const chosen = recTargetName((to as { target?: unknown }).target ?? null, ctx);
      return row(rec === chosen ? `보낼 곳을 확정했어요 · ${chosen} (AI 추천 그대로)` : `보낼 곳을 확정했어요 · ${chosen} (AI 추천: ${rec})`);
    }
    case "ai_note":
      return row(d.reason ?? "비고를 남겼어요", { body: aiNoteBody(to, ctx) });
    case "wont_do_proposed":
      return row("안 하기로 하자고 제안했어요", { note: reason });
    case "group_deleted":
      return row("담당 그룹이 삭제되어 미배정으로 옮겨졌어요");
    default:
      return row(d.type, { note: reason });
  }
}

/** 수정 이벤트 요약: "카테고리 결함 → 개선사항 · 담당 미배정 → 프론트 그룹 · 제목·본문". 본문은 바뀐 사실만 안다(값은 이벤트에 없다). */
function editSummary(from: Record<string, unknown>, to: Record<string, unknown>, ctx: Ctx): string {
  const parts: string[] = [];
  if ("category" in to) {
    parts.push(`카테고리 ${CATEGORY_LABEL[from.category as Category] ?? "?"} → ${CATEGORY_LABEL[to.category as Category] ?? "?"}`);
  }
  if ("targetUserId" in to || "targetGroupId" in to || "assigneeId" in to) parts.push(`담당 ${targetName(from, ctx)} → ${targetName(to, ctx)}`);
  const text = [to.title !== undefined && "제목", to.body && "본문"].filter(Boolean).join("·");
  if (text) parts.push(text);
  return parts.join(" · ");
}

function statusBadge(status: unknown): React.ReactNode {
  return typeof status === "string" && status in STATUS_LABEL ? <StatusBadge status={status as TicketStatus} /> : undefined;
}

function aiNoteBody(to: Record<string, unknown>, ctx: Ctx): React.ReactNode {
  if (to.note === "duplicate_candidates") {
    const cs = (to.candidates as { ticketId: string; number: number | null; title: string; reason: string }[]) ?? [];
    return (
      <ul className="flex flex-col gap-2">
        {cs.map((c) => (
          <li key={c.ticketId} className="flex flex-col gap-1">
            <TicketChip projectId={ctx.projectId} t={{ id: c.ticketId, number: ctx.refs[c.ticketId]?.number ?? c.number ?? 0, title: ctx.refs[c.ticketId]?.title ?? c.title, status: ctx.refs[c.ticketId]?.status }} />
            <span>{c.reason}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (to.note === "resolution") {
    const ev = (to.evidence as EvidenceItem[]) ?? [];
    return (
      <div className="flex flex-col gap-2">
        <p>{String(to.message ?? "")}</p>
        <EvidenceList items={ev} ctx={ctx} weak={to.strength === "weak"} />
      </div>
    );
  }
  if (to.note === "target_recommendation") {
    return <p>{`${recTargetName(to.target, ctx)} · ${String(to.reason ?? "")}`}</p>;
  }
  return undefined;
}

function EvidenceList({ items, ctx, weak }: { items: EvidenceItem[]; ctx: Ctx; weak?: boolean }) {
  if (!items.length) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {items.map((e) => (
        <li key={e.ref} className="min-w-0">
          <EvidenceLink item={e} projectId={ctx.projectId} repoUrl={ctx.repoUrl} refs={ctx.refs} weak={weak} />
        </li>
      ))}
    </ul>
  );
}

/** "Claude · 해소 검사". 리드 또는 에이전트 관리 권한자에게만 에이전트 이름이 관리자 화면의 그 카드로 가는 링크다. */
function judgmentWho(provider: string | undefined, role: string, ctx: Ctx): React.ReactNode {
  const agent = agentRoleName(role);
  return (
    <>
      {providerName(provider) ?? "AI"} ·{" "}
      {ctx.canManageAgents ? (
        <Link href={`/p/${ctx.projectId}/admin/agents#${agentAnchorId(role)}`} className="underline underline-offset-2">
          {agent}
        </Link>
      ) : (
        agent
      )}
    </>
  );
}

function judgmentRow(item: TimelineItem, ctx: Ctx): Row | null {
  const d = item.data as {
    id: string;
    role: string;
    stage: ReviewStage | null;
    round: number | null;
    status: string;
    error: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    traceId: string | null;
    profileVersion: number | null;
  };
  const name = d.stage ? STAGE_NAME[d.stage] : (ROLE_NAME[d.role] ?? d.role);
  const isResult = !d.stage && d.role === "summarizer";
  const label = `${name}${d.round ? ` 라운드 ${d.round}` : ""}`;
  const staff = ctx.viewerRole === "lead" || ctx.viewerRole === "developer";
  const tokens = d.inputTokens != null ? `토큰 ${tokensLabel(d.inputTokens)}+${tokensLabel(d.outputTokens ?? 0)}` : null;
  return {
    key: d.id,
    at: item.at,
    who: judgmentWho(item.actor.provider, d.role, ctx),
    ai: true,
    system: false,
    provider: item.actor.provider,
    what: isResult
      ? d.status === "failed"
        ? "AI 검토 결과를 만들지 못했어요"
        : "AI 검토 결과를 만들었어요"
      : d.status === "failed"
        ? `${label} 판단에 실패했어요`
        : `${label} 판단을 마쳤어요`,
    meta: staff && (d.profileVersion || tokens) ? [d.profileVersion ? `지시사항 v${d.profileVersion}` : null, tokens].filter(Boolean).join(" · ") : undefined,
    note: staff && d.status === "failed" && d.error ? { label: "오류", text: d.error } : undefined,
    trace: staff && d.traceId && ctx.traceBase ? `${ctx.traceBase.replace(/\/$/, "")}/trace/${encodeURIComponent(d.traceId)}` : null,
  };
}

function turnRow(item: TimelineItem, ctx: Ctx): Row | null {
  const d = item.data as { id: string; kind: string; round: number | null; payload: unknown; response: unknown };
  const base = { key: d.id, at: item.at, who: providerName(item.actor.provider) ?? "AI", ai: true, system: false, provider: item.actor.provider };
  const response = d.response as Record<string, unknown> | null;
  switch (d.kind) {
    case "duplicate_candidates": {
      const p = d.payload as { candidates: { ticketId: string; number: number | null; title: string; reason: string }[] };
      const answer = response ? (response.choice === "same" ? "요청자: 같은 건이에요" : "요청자: 다른 건이에요") : null;
      return {
        ...base,
        what: `같은 건일 수 있는 티켓 ${p.candidates.length}건을 찾았어요`,
        body: (
          <div className="flex flex-col gap-2">
            <ul className="flex flex-col gap-2">
              {p.candidates.map((c) => (
                <li key={c.ticketId} className="flex flex-col gap-1">
                  <TicketChip projectId={ctx.projectId} t={{ id: c.ticketId, number: ctx.refs[c.ticketId]?.number ?? c.number ?? 0, title: ctx.refs[c.ticketId]?.title ?? c.title, status: ctx.refs[c.ticketId]?.status }} />
                  <span>{c.reason}</span>
                </li>
              ))}
            </ul>
            {answer && <p className="text-muted-text">{answer}</p>}
          </div>
        ),
      };
    }
    case "resolution": {
      const p = d.payload as { kind: WithdrawKind; message: string; evidence: EvidenceItem[]; strength: string };
      const choice = { resolved: "해결됐어요", continue: "인터뷰 계속", submit: "그대로 제출" }[String(response?.choice ?? "")] ?? null;
      return {
        ...base,
        what: `${WITHDRAW_LABEL[p.kind] ?? "해소"}일 수 있다고 알려 드렸어요`,
        body: (
          <div className="flex flex-col gap-2">
            <p>{p.message}</p>
            <EvidenceList items={p.evidence} ctx={ctx} weak={p.strength === "weak"} />
            {choice && <p className="text-muted-text">요청자: {choice}</p>}
          </div>
        ),
      };
    }
    case "questions": {
      const p = d.payload as { round: number; questions: { id: string; prompt: string; type: string }[] };
      const answers = new Map(((response?.answers as { questionId: string; value: string | string[]; attachmentUrls?: string[] }[]) ?? []).map((a) => [a.questionId, a]));
      return {
        ...base,
        what: `라운드 ${p.round} 질문 ${p.questions.length}개를 드렸어요`,
        body: (
          <dl className="grid gap-2">
            {p.questions.map((q) => {
              const a = answers.get(q.id);
              const v = !a ? (response ? "답하지 않음" : "답변 대기") : a.value === "unknown" ? "모르겠어요" : Array.isArray(a.value) ? a.value.join(", ") : a.value || (a.attachmentUrls?.length ? `이미지 ${a.attachmentUrls.length}개` : "");
              return (
                <div key={q.id} className="flex flex-col">
                  <dt className="text-muted-text">{q.prompt}</dt>
                  <dd className="font-medium">{v}</dd>
                </div>
              );
            })}
          </dl>
        ),
      };
    }
    case "ready": {
      const p = d.payload as { target: unknown; reason: string; evidence: EvidenceItem[] };
      return {
        ...base,
        what: p.target ? `맡을 곳을 추천했어요 · ${recTargetName(p.target, ctx)}` : "추천할 대상을 찾지 못했어요",
        body: p.target && p.reason ? <p>{p.reason}</p> : undefined,
      };
    }
    case "failed":
      return { ...base, what: "AI 검토에 실패했어요" };
    default:
      return null;
  }
}

const toRow = (item: TimelineItem, ctx: Ctx): Row | null => {
  if (item.kind === "event") return eventRow(item, ctx);
  if (item.kind === "judgment") return judgmentRow(item, ctx);
  if (item.kind === "review_turn") return turnRow(item, ctx);
  return null; // 댓글은 이력이 아니라 댓글 섹션이 그린다.
};

/** 화면에 그려지지 않는 이벤트(단계 변경·댓글 알림)는 묶거나 셈하기 전에 뺀다. */
const hidden = (item: TimelineItem) =>
  item.kind === "event" && ((item.data as { type?: string }).type === "review_stage_changed" || (item.data as { type?: string }).type === "commented");


/** 시각은 줄 끝에 붙이고(좁으면 다음 줄 오른쪽) 행동 문구와 모양을 달리한다: 흐린 작은 고정폭 글씨. */
const TIME = "ml-auto shrink-0 whitespace-nowrap font-mono text-xs text-faint";

function RowItem({ r, i }: { r: Row; i: number }) {
  return (
    <li className={cn("rise flex gap-3.5 py-3", r.ai && "ai-scope")} style={{ ...(r.ai ? aiScopeStyle(r.provider) : undefined), ...listStagger(i, 0.03) }}>
      <div
        aria-hidden
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
          r.ai ? "bg-ai-tint text-ai-text ring-1 ring-ai-ring" : r.system ? "bg-sunken text-faint" : "bg-sunken text-text",
        )}
      >
        {r.ai ? <AiIcon className="size-3.5" /> : r.system ? <span className="size-1.5 rounded-full bg-faint" /> : r.initial}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className={cn("font-semibold", r.ai ? "text-ai-text" : r.system ? "text-muted-text" : "text-text")}>
            {r.ai && <span className="sr-only">AI </span>}
            {r.who}
          </span>
          <span className="min-w-0 text-text">{r.what}</span>
          {r.badge}
          {r.trace && (
            <a href={r.trace} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-ai-text underline underline-offset-2">
              실행 추적 보기
              <ExternalLink className="size-3" aria-hidden />
            </a>
          )}
          <time dateTime={r.at.toISOString()} className={TIME}>
            {formatStamp(r.at)}
          </time>
        </div>
        {r.meta && <p className="font-mono text-xs text-faint">{r.meta}</p>}
        {r.note && (
          <p className="whitespace-pre-wrap text-[13px] leading-[1.6] text-faint [overflow-wrap:anywhere]">
            {r.note.label}: {r.note.text}
          </p>
        )}
        {r.body && (
          <div className={cn("rounded-[10px] px-3.5 py-3 text-sm leading-[1.7]", r.ai ? "border border-ai-ring bg-ai-tint" : "bg-sunken")}>{r.body}</div>
        )}
      </div>
    </li>
  );
}

/** AI 검토 묶음 한 줄 요약. 제공자 이름은 묶음 안 판단 기록에서만 얻는다(추정 금지). */
function ReviewGroupItem({ g, ctx, i }: { g: AiReviewGroup; ctx: Ctx; i: number }) {
  const provider = g.items.find((it) => it.kind === "judgment" && it.actor.provider)?.actor.provider;
  const start = formatTime(g.from);
  const end = formatTime(g.to);
  const parts = [
    g.judgments > 0 ? `판단 ${g.judgments}건` : null,
    g.rounds > 0 ? `인터뷰 ${g.rounds}라운드` : null,
    g.tokens != null ? `토큰 ${tokensLabel(g.tokens)}` : null,
  ].filter(Boolean);
  const rows = g.items.map((it) => toRow(it, ctx)).filter((r): r is Row => r !== null);
  return (
    <li className="rise ai-scope flex flex-col" style={{ ...aiScopeStyle(provider), ...listStagger(i, 0.03) }}>
      <AiReviewFold
        head={
          <>
            <div aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-ai-tint text-ai-text ring-1 ring-ai-ring">
              <AiIcon className="size-3.5" />
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <span className="font-semibold text-ai-text">
                <span className="sr-only">AI </span>
                {providerName(provider) ?? "AI"}
              </span>
              <span className="text-text">{["AI 검토", ...parts].join(" · ")}</span>
              {g.failed && <span className="font-medium text-destructive">실패</span>}
              {/* 펼침 표시는 요약 문구 바로 뒤에 둔다(줄 끝에 두면 시각 열이 다른 행과 어긋난다). */}
              <ChevronRight aria-hidden className="size-4 shrink-0 text-faint transition-transform group-aria-expanded:rotate-90" />
              <span className={TIME}>{`${formatStamp(g.from).split(" ")[0]} ${start === end ? start : `${start}–${end}`}`}</span>
            </div>
          </>
        }
      >
        {rows.map((r, k) => (
          <RowItem key={r.key} r={r} i={k} />
        ))}
      </AiReviewFold>
    </li>
  );
}

/**
 * 활동 이력 섹션(댓글은 뺀다), 최신순. 머리(제목 + 개수 + 펼치기/접기)만 보이고 목록은 기본 접힘이다.
 * 한 번의 AI 검토는 한 줄 요약으로 묶여 접혀 있다(펼치면 진행 순서). AI 항목은 원 안의 AI 아이콘 + 제공자 이름 + 연한 바탕(디자인 규칙 4),
 * 사람은 이름 첫 글자. 이벤트에 딸린 사유·메모는 말풍선이 아니라 줄 아래 흐린 글씨로, 시각은 줄 끝에 따로 둔다.
 * 리드·개발자에게는 판단의 지시사항 버전·토큰과 (있으면) "실행 추적 보기"가 보인다.
 */
export function ActivityHistory({ items, ...ctx }: Ctx & { items: TimelineItem[] }) {
  const entries = groupTimeline(items.filter((it) => !hidden(it)));
  const render = (e: (typeof entries)[number], i: number) => {
    if (e.kind === "ai_review") return <ReviewGroupItem key={e.items[0].data.id} g={e} ctx={ctx} i={i} />;
    const r = toRow(e, ctx);
    return r ? <RowItem key={r.key} r={r} i={i} /> : null;
  };
  return (
    <HistorySection count={entries.length}>
      {entries.length === 0 ? <p className="text-sm text-faint">아직 활동이 없어요.</p> : <ol className="flex flex-col">{entries.map(render)}</ol>}
    </HistorySection>
  );
}

/** 댓글 목록(오래된 것부터). 작성자 + 시각(오른쪽, 흐림) + 본문 말풍선. 내 댓글은 수정·삭제, 리드는 삭제. 삭제된 댓글은 흐린 한 줄. */
export function CommentList({
  items,
  projectId,
  ticketId,
  viewerId,
  viewerRole,
}: {
  items: TimelineItem[];
  projectId: string;
  ticketId: string;
  viewerId: string;
  viewerRole: MemberRole;
}) {
  if (items.length === 0) return <p className="text-sm text-faint">아직 댓글이 없어요.</p>;
  return (
    <ul className="flex flex-col gap-4">
      {items.map((it) => {
        const d = it.data as { id: string; authorId: string; body: string; editedAt: Date | null; deletedAt: Date | null };
        return (
          <CommentItem
            key={d.id}
            projectId={projectId}
            ticketId={ticketId}
            viewerId={viewerId}
            viewerRole={viewerRole}
            comment={{ id: d.id, authorId: d.authorId, authorName: it.actor.name ?? null, at: it.at, body: d.body, editedAt: d.editedAt, deletedAt: d.deletedAt }}
          />
        );
      })}
    </ul>
  );
}
