"use client";

import { useState, useTransition } from "react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SecretInput } from "@/components/admin/secret-input";
import { SettingsCard } from "@/components/admin/settings-card";
import { AiKeysCard, type AiKeyView } from "@/components/admin/ai-keys-card";
import { Label } from "@/components/ui/label";
import { reindexSearchAction, setAccentDefaultAction, setDefaultProviderAction, setRepoAccessAction } from "@/app/p/[projectId]/admin/actions";
import { useTicketAction } from "@/components/ticket/use-ticket-action";
import { AI_PROVIDERS, normalizeHex, providerAiTokens, providerPalette } from "@/lib/theme/accent";
import type { ProjectSummary } from "@/lib/projects/admin";
import { reindexResultText } from "@/lib/search/reindex-copy";

function ProviderCard({ projectId, project }: { projectId: string; project: ProjectSummary }) {
  const { execute, pending, error } = useTicketAction();
  return (
    <SettingsCard title="기본 AI 제공자" id="provider-h">
      <RadioGroupPrimitive.Root
        aria-labelledby="provider-h"
        value={project.defaultProvider}
        disabled={pending}
        onValueChange={(v) => void execute(() => setDefaultProviderAction(projectId, { provider: v }), { success: "기본 AI 제공자를 바꿨어요." })}
        className="flex flex-wrap gap-2"
      >
        {AI_PROVIDERS.map((p) => (
          <RadioGroupPrimitive.Item
            key={p}
            value={p}
            className="inline-flex h-9 items-center rounded-full border border-line bg-surface px-3.5 text-sm text-muted-text outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 data-[state=checked]:border-brand data-[state=checked]:bg-brand-sel data-[state=checked]:font-medium data-[state=checked]:text-text"
          >
            {providerAiTokens(p).name}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
      <p className="text-sm text-muted-text">이미 만든 에이전트의 모델은 그대로예요. 화면 기본 강조색만 이 제공자를 따라가요.</p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsCard>
  );
}

function AccentCard({ projectId, project }: { projectId: string; project: ProjectSummary }) {
  const { execute, pending, error, setError } = useTicketAction();
  const [hex, setHex] = useState(project.accentDefault ?? "");
  const fallback = providerPalette(project.defaultProvider).accent;
  const valid = normalizeHex(hex);
  return (
    <SettingsCard title="프로젝트 기본 강조색" id="accent-h">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-2">
          <Label htmlFor="accent-hex">강조색 (#RRGGBB)</Label>
          <Input id="accent-hex" name="accent-hex" autoComplete="off" value={hex} placeholder={fallback} onChange={(e) => { setHex(e.target.value); setError(null); }} className="w-40 font-mono" />
        </div>
        <span aria-hidden="true" className="size-10 rounded-lg border border-line" style={{ background: valid ?? fallback }} />
        <Button type="button" disabled={pending || !valid} onClick={() => void execute(() => setAccentDefaultAction(projectId, { hex: hex.trim() }), { success: "강조색을 저장했어요." })}>
          저장
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending || !project.accentDefault}
          onClick={() => void execute(() => setAccentDefaultAction(projectId, { hex: null }), { success: "제공자 색으로 돌렸어요.", onSuccess: () => setHex("") })}
        >
          제공자 색으로
        </Button>
      </div>
      <p className="text-sm text-muted-text">비워 두면 기본 AI 제공자의 색을 써요. 각자 프로필 메뉴에서 자기 화면의 색을 따로 고를 수 있어요.</p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsCard>
  );
}

const SEGMENT_ITEM =
  "inline-flex h-9 items-center rounded-full border border-line bg-surface px-3.5 text-sm text-muted-text outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 data-[state=checked]:border-brand data-[state=checked]:bg-brand-sel data-[state=checked]:font-medium data-[state=checked]:text-text";

function RepoAccessCard({ projectId, project }: { projectId: string; project: ProjectSummary }) {
  const { execute, pending, error, setError } = useTicketAction();
  const [visibility, setVisibility] = useState<"public" | "private">(project.repoVisibility);
  const [token, setToken] = useState("");
  // 비공개로 바꾸려면 토큰이 필요하고, 이미 비공개면 토큰을 새로 넣을 때만 저장한다. 공개로 돌리는 건 지금이 비공개일 때만.
  const canSave = visibility === "private" ? !!token.trim() : project.repoVisibility === "private";
  return (
    <SettingsCard title="GitHub 레포" id="repo-access-h">
      <p className="text-sm text-muted-text">{project.repoUrl.replace("https://github.com/", "")}</p>
      <RadioGroupPrimitive.Root
        aria-label="레포 공개 여부"
        value={visibility}
        disabled={pending}
        onValueChange={(v) => {
          setVisibility(v as "public" | "private");
          setError(null);
        }}
        className="flex flex-wrap gap-2"
      >
        <RadioGroupPrimitive.Item value="public" className={SEGMENT_ITEM}>
          공개 레포
        </RadioGroupPrimitive.Item>
        <RadioGroupPrimitive.Item value="private" className={SEGMENT_ITEM}>
          비공개 레포
        </RadioGroupPrimitive.Item>
      </RadioGroupPrimitive.Root>
      {visibility === "private" && (
        <div className="flex flex-col gap-2">
          <Label htmlFor="token-input">{project.hasGithubToken ? "새 토큰으로 바꾸기" : "GitHub 토큰"}</Label>
          <SecretInput id="token-input" value={token} placeholder={project.hasGithubToken ? "등록됨 · 바꿀 때만 입력" : "읽기 권한이 있는 토큰"} onChange={(e) => setToken(e.target.value)} className="w-72" />
          <p className="text-sm text-muted-text">
            상태: <strong data-testid="token-status">{project.hasGithubToken ? "토큰 등록됨" : "없음"}</strong> · 저장한 토큰은 암호화되고, 다시 보여주지 않아요.
          </p>
        </div>
      )}
      {visibility === "public" && <p className="text-sm text-muted-text">공개 레포는 토큰 없이 읽어요. 비공개에서 바꾸면 저장된 토큰은 지워져요.</p>}
      <div>
        <Button
          type="button"
          disabled={pending || !canSave}
          onClick={() =>
            void execute(() => setRepoAccessAction(projectId, visibility === "public" ? { visibility } : { visibility, token: token.trim() || null }), {
              success: "레포 설정을 저장했어요.",
              onSuccess: () => setToken(""),
            })
          }
        >
          {pending ? "확인하는 중…" : "저장"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsCard>
  );
}

function SearchCard({ projectId, serviceConnected }: { projectId: string; serviceConnected: boolean }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  function run() {
    setResult(null);
    setError(null);
    startTransition(async () => {
      try {
        const res = await reindexSearchAction(projectId);
        if (res.ok) setResult(reindexResultText(res.data));
        else setError(res.error);
      } catch {
        setError("연결이 끊겼어요. 잠시 뒤에 다시 시도해 주세요.");
      }
    });
  }
  return (
    <SettingsCard title="검색" id="search-h">
      <p className="text-sm text-muted-text">새 검색 방식으로 기존 티켓을 다시 색인해요. 몇 분 걸릴 수 있어요.</p>
      <div>
        <Button type="button" variant="outline" disabled={pending} onClick={run}>
          {pending ? "대기열에 넣는 중…" : "검색 색인 다시 만들기"}
        </Button>
      </div>
      {!serviceConnected && <p className="text-sm text-muted-text/70">검색 서비스가 연결되지 않아 글자 검색만 써요.</p>}
      {result && (
        <p role="status" className="text-sm">
          {result}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsCard>
  );
}

export function ProjectSettings({ projectId, project, aiKeys, searchServiceConnected }: { projectId: string; project: ProjectSummary; aiKeys: AiKeyView[]; searchServiceConnected: boolean }) {
  return (
    <div className="flex flex-col gap-6">
      <AiKeysCard projectId={projectId} keys={aiKeys} defaultProvider={project.defaultProvider} />
      <ProviderCard projectId={projectId} project={project} />
      <AccentCard projectId={projectId} project={project} />
      <RepoAccessCard projectId={projectId} project={project} />
      <SearchCard projectId={projectId} serviceConnected={searchServiceConnected} />
    </div>
  );
}
