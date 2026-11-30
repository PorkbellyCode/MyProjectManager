import Link from "next/link";
import { KeyRound } from "lucide-react";
import { cn } from "@/lib/utils";

export type AiKeyTask = "repoAnalysis" | "ticketReview";

const MESSAGE: Record<AiKeyTask, string> = {
  repoAnalysis: "레포 분석에는 AI API 키가 필요해요.",
  ticketReview: "AI 검토에는 AI API 키가 필요해요.",
};

/** AI 키가 없어서 기능을 못 쓸 때 보여 주는 안내. 리드에게는 설정 링크, 그 밖의 멤버에게는 요청 문구. */
export function AiKeyNotice({ task, isLead, projectId, className }: { task: AiKeyTask; isLead: boolean; projectId: string; className?: string }) {
  return (
    <div role="note" className={cn("flex gap-2 rounded-[10px] border border-line bg-sunken px-3 py-2.5 text-[13px] leading-[1.6] text-muted-text", className)}>
      <KeyRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p>
        {MESSAGE[task]}{" "}
        {isLead ? (
          <Link href={`/p/${projectId}/admin/settings`} className="font-medium text-text underline underline-offset-2">
            프로젝트 설정에서 키 등록하기
          </Link>
        ) : (
          "프로젝트 리드에게 요청해 주세요."
        )}
      </p>
    </div>
  );
}
