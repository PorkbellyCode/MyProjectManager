"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SecretInput } from "@/components/admin/secret-input";
import { SettingsCard } from "@/components/admin/settings-card";
import { deleteAiKeyAction, saveAiKeyAction } from "@/app/p/[projectId]/admin/actions";
import { useTicketAction } from "@/components/ticket/use-ticket-action";
import { AI_PROVIDERS, providerAiTokens } from "@/lib/theme/accent";
import type { AiProvider } from "@/lib/db/schema";

/** 화면에 내려오는 키 요약. 평문은 서버 밖으로 나오지 않는다. */
export type AiKeyView = { provider: AiProvider; last4: string; verifiedAt: Date };

/** 서버·클라이언트 시간대가 달라도 같은 글자가 나오도록 한국 시간으로 고정한다. */
const dateLabel = (d: Date) => new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", timeZone: "Asia/Seoul" }).format(d);

function ProviderRow({ projectId, provider, saved, isDefault }: { projectId: string; provider: AiProvider; saved: AiKeyView | undefined; isDefault: boolean }) {
  const { execute, pending, error, setError } = useTicketAction();
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const name = providerAiTokens(provider).name;
  const showInput = !saved || replacing;

  function save() {
    void execute(() => saveAiKeyAction(projectId, { provider, key }), {
      success: `${name} 키를 저장했어요.`,
      onSuccess: () => {
        setKey("");
        setReplacing(false);
      },
    });
  }

  return (
    <li data-provider={provider} className="flex flex-col gap-2 border-t border-line pt-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex w-28 items-center gap-2 text-sm font-medium">
          {name}
          {isDefault && <span className="rounded-full bg-brand-sel px-2 py-0.5 text-xs font-medium text-text">기본</span>}
        </span>
        {pending ? (
          <span role="status" className="inline-flex items-center gap-2 text-sm text-muted-text">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            확인하는 중…
          </span>
        ) : showInput ? (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (key.trim()) save();
            }}
          >
            <SecretInput
              aria-label={`${name} API 키`}
              placeholder="API 키"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setError(null);
              }}
              className="w-72"
            />
            <Button type="submit" disabled={!key.trim()}>
              저장
            </Button>
            {replacing && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setReplacing(false);
                  setKey("");
                  setError(null);
                }}
              >
                취소
              </Button>
            )}
          </form>
        ) : (
          <>
            <span className="text-sm" data-testid={`key-status-${provider}`}>
              …{saved.last4} 등록됨 · {dateLabel(saved.verifiedAt)} 확인
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" aria-label={`${name} 키 교체`} onClick={() => setReplacing(true)}>
                교체
              </Button>
              {confirming ? (
                <>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    aria-label={`${name} 키 정말 삭제`}
                    onClick={() => void execute(() => deleteAiKeyAction(projectId, { provider }), { success: `${name} 키를 삭제했어요.`, onSuccess: () => setConfirming(false) })}
                  >
                    정말 삭제
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(false)}>
                    취소
                  </Button>
                </>
              ) : (
                <Button type="button" variant="outline" size="sm" aria-label={`${name} 키 삭제`} onClick={() => setConfirming(true)}>
                  삭제
                </Button>
              )}
            </div>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

export function AiKeysCard({ projectId, keys, defaultProvider }: { projectId: string; keys: AiKeyView[]; defaultProvider: AiProvider }) {
  return (
    <SettingsCard title="AI API 키" id="ai-keys-h">
      <ul className="flex flex-col gap-3">
        {AI_PROVIDERS.map((p) => (
          <ProviderRow key={p} projectId={projectId} provider={p} saved={keys.find((k) => k.provider === p)} isDefault={p === defaultProvider} />
        ))}
      </ul>
      <p className="text-sm text-muted-text">키는 암호화해서 저장하고, 끝 네 자리만 보여줘요. 이 프로젝트의 AI 작업에만 쓰여요.</p>
    </SettingsCard>
  );
}
