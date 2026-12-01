import { Bot } from "lucide-react";
import { cn } from "@/lib/utils";

/** AI 표시 아이콘. 특정 회사 로고처럼 보이지 않는 중립 아이콘 하나만 쓴다(바꿀 때는 여기만). */
export function AiIcon({ className }: { className?: string }) {
  return <Bot aria-hidden="true" className={cn("size-4 shrink-0", className)} />;
}
