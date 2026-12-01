"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fadeUpDelay } from "@/lib/motion";
import type { TargetOptions } from "@/lib/tickets/detail";
import type { TicketFormValues } from "@/app/p/[projectId]/tickets/schemas";
import { TicketForm } from "./ticket-form";

/**
 * 원문 섹션. 고칠 수 있는 사람(`canEdit`)에게는 머리에 "수정" 버튼이 있고, 누르면 이 자리가 수정 폼으로 바뀐다
 * (기존 작성 폼 재사용). 저장하거나 취소(버튼·Esc)하면 원문 보기로 돌아온다.
 * 원문 보기(`children`)는 서버에서 그려 넘겨 받는다.
 */
export function OriginalSection({
  heading,
  canEdit,
  projectId,
  ticketId,
  version,
  initial,
  targets,
  isLead,
  children,
}: {
  heading: string;
  canEdit: "author" | "lead" | null;
  projectId: string;
  ticketId: string;
  version: number;
  initial: TicketFormValues;
  targets: TargetOptions;
  isLead: boolean;
  children: React.ReactNode;
}) {
  const [editing, setEditing] = useState(false);

  return (
    <section aria-label="원문" className="rise flex flex-col gap-3 rounded-[14px] border border-line bg-surface p-6" style={fadeUpDelay(2)}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">{editing ? "원문 수정" : heading}</h2>
        {canEdit && !editing && (
          <Button type="button" variant="outline" size="sm" className="h-8 rounded-[8px] pointer-coarse:h-11" onClick={() => setEditing(true)}>
            <Pencil aria-hidden />
            수정
          </Button>
        )}
      </div>
      {editing && canEdit ? (
        <TicketForm
          // 버전이 바뀌면(저장·다른 사람의 수정) 폼을 새로 만들어 낡은 값이 남지 않게 한다.
          key={version}
          projectId={projectId}
          aiAvailable={false}
          isLead={isLead}
          targets={targets}
          edit={{ ticketId, version, initial, canEditTarget: canEdit === "author", onDone: () => setEditing(false) }}
        />
      ) : (
        children
      )}
    </section>
  );
}
