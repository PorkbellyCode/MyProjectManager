"use client";

import { useEffect, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { useEditorState, type Editor } from "@tiptap/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MarkdownEditor } from "@/components/editor/markdown-editor";
import { deleteCommentAction, editCommentAction } from "@/app/p/[projectId]/tickets/actions";
import { editCommentSchema } from "@/app/p/[projectId]/tickets/schemas";
import { formatDateTime, formatStamp } from "@/lib/datetime";
import { MarkdownView } from "./markdown";
import { useTicketAction } from "./use-ticket-action";

export type CommentView = {
  id: string;
  authorId: string;
  authorName: string | null;
  at: Date;
  body: string;
  editedAt: Date | null;
  deletedAt: Date | null;
};

const LINK_BTN =
  "rounded-sm text-xs text-muted-text underline-offset-4 outline-none hover:text-text hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:items-center pointer-coarse:px-1";

/** 같은 Tiptap 편집기로 그 자리에서 고친다. Esc = 취소. 본문을 비우면 저장할 수 없다. */
function CommentEditor({ projectId, ticketId, comment, onDone }: { projectId: string; ticketId: string; comment: CommentView; onDone: () => void }) {
  const [uploading, setUploading] = useState(false);
  const { execute, pending } = useTicketAction();
  const form = useForm<{ commentId: string; body: string }>({
    resolver: zodResolver(editCommentSchema),
    defaultValues: { commentId: comment.id, body: comment.body },
  });
  const [editor, setEditor] = useState<Editor | null>(null);
  const empty = useEditorState({ editor, selector: ({ editor: e }) => (e ? e.isEmpty : true) }) ?? true;
  const error = form.formState.errors.body?.message;

  const onSubmit = form.handleSubmit((v) => execute(() => editCommentAction(projectId, ticketId, v), { onSuccess: onDone }));

  return (
    <form
      onSubmit={onSubmit}
      noValidate
      aria-label="댓글 수정"
      className="flex flex-col gap-2"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onDone();
        }
      }}
    >
      <Controller
        control={form.control}
        name="body"
        render={({ field }) => (
          <MarkdownEditor
            value={field.value}
            onChange={field.onChange}
            projectId={projectId}
            label="댓글 수정"
            minHeight={72}
            onUploadingChange={setUploading}
            onReady={(e) => {
              setEditor(e);
              e.commands.focus("end");
            }}
          />
        )}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" className="rounded-[10px]" onClick={onDone} disabled={pending}>
          취소
        </Button>
        <Button type="submit" className="rounded-[10px]" disabled={pending || uploading || empty}>
          {pending && <Loader2 className="animate-spin" aria-hidden />}
          저장
        </Button>
      </div>
    </form>
  );
}

/** "삭제"를 한 번 누르면 "정말 삭제"로 바뀐다. 3초가 지나거나 포커스가 빠지면 원래대로. */
function DeleteButton({ projectId, ticketId, commentId }: { projectId: string; ticketId: string; commentId: string }) {
  const { execute, pending } = useTicketAction();
  const [confirming, setConfirming] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!confirming) return;
    timer.current = setTimeout(() => setConfirming(false), 3000);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [confirming]);

  if (pending) return <Loader2 aria-label="지우는 중" role="status" className="size-3.5 animate-spin text-muted-text" />;
  return confirming ? (
    <button
      type="button"
      aria-label="댓글 정말 삭제"
      autoFocus
      onBlur={() => setConfirming(false)}
      onClick={() => void execute(() => deleteCommentAction(projectId, ticketId, { commentId }), { onConflict: () => setConfirming(false) }).then(() => setConfirming(false))}
      className={`${LINK_BTN} font-medium text-destructive hover:text-destructive`}
    >
      정말 삭제
    </button>
  ) : (
    <button type="button" aria-label="댓글 삭제" onClick={() => setConfirming(true)} className={LINK_BTN}>
      삭제
    </button>
  );
}

const TIME_CLS = "shrink-0 whitespace-nowrap font-mono text-xs text-faint";

/**
 * 댓글 한 건. 내 댓글에는 "수정"·"삭제", 리드는 남의 댓글에도 "삭제"(항상 보이는 텍스트 버튼, hover 전용 아님).
 * 삭제된 댓글은 말풍선 대신 흐린 한 줄로 남긴다.
 */
export function CommentItem({
  projectId,
  ticketId,
  viewerId,
  viewerRole,
  comment: c,
}: {
  projectId: string;
  ticketId: string;
  viewerId: string;
  viewerRole: string;
  comment: CommentView;
}) {
  const [editing, setEditing] = useState(false);
  const deleted = c.deletedAt !== null;
  const mine = c.authorId === viewerId;
  const canEdit = mine && !deleted;
  const canDelete = !deleted && (mine || viewerRole === "lead");
  const name = c.authorName ?? "알 수 없음";

  return (
    <li data-testid="comment" data-deleted={deleted || undefined} className="flex gap-3.5">
      <div aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sunken text-xs font-semibold text-text">
        {(c.authorName ?? "?").slice(0, 1)}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
          <span className="font-semibold text-text">{name}</span>
          {deleted && <span className="text-faint">삭제된 댓글이에요.</span>}
          <div className="ml-auto flex items-center gap-x-2">
            {canEdit && !editing && (
              <button type="button" aria-label="댓글 수정" onClick={() => setEditing(true)} className={LINK_BTN}>
                수정
              </button>
            )}
            {canDelete && !editing && <DeleteButton projectId={projectId} ticketId={ticketId} commentId={c.id} />}
            <time dateTime={c.at.toISOString()} className={TIME_CLS}>
              {formatStamp(c.at)}
            </time>
            {c.editedAt && !deleted && (
              <span title={`수정 ${formatDateTime(c.editedAt)}`} className="shrink-0 whitespace-nowrap text-xs text-faint">
                (수정됨)
              </span>
            )}
          </div>
        </div>
        {deleted ? null : editing ? (
          <CommentEditor projectId={projectId} ticketId={ticketId} comment={c} onDone={() => setEditing(false)} />
        ) : (
          <div className="rounded-[10px] bg-sunken px-3.5 py-3 text-sm leading-[1.7]">
            <MarkdownView source={c.body} className="text-sm" />
          </div>
        )}
      </div>
    </li>
  );
}
