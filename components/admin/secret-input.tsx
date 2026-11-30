import * as React from "react";
import { Input } from "@/components/ui/input";

/**
 * 비밀 값(API 키·토큰) 입력 칸. 브라우저·비밀번호 관리자가 저장하거나 채워 넣지 않도록 속성을 고정한다.
 * 저장에 성공하면 호출한 쪽이 값을 비운다.
 */
export function SecretInput(props: Omit<React.ComponentProps<typeof Input>, "type" | "autoComplete">) {
  return <Input {...props} type="password" autoComplete="new-password" data-1p-ignore data-lpignore="true" spellCheck={false} />;
}
