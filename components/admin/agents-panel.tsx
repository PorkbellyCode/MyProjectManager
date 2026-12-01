"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toolLabel } from "@/lib/agents/tool-labels";
import { Select, SelectContent, SelectGroup, SelectItem, SelectItemText, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MarkdownEditor } from "@/components/editor/markdown-editor";
import { saveAgentProfileAction } from "@/app/p/[projectId]/admin/actions";
import { useTicketAction } from "@/components/ticket/use-ticket-action";
import type { AdminAgent } from "@/lib/projects/admin";
import type { AgentRole } from "@/lib/agents/profiles";
import type { AiProvider } from "@/lib/db/schema";
import { formatDateTime } from "@/lib/datetime";
import { MODEL_CHOICES, isAllowedModel, modelValue } from "@/lib/ai/models";
import { providerAiTokens } from "@/lib/theme/accent";

const PROVIDERS: AiProvider[] = ["anthropic", "openai", "google"];

/** 제공자별 그룹(Claude/ChatGPT/Gemini). 키가 없는 제공자는 항목을 비활성으로 두고 "(키 없음)"을 붙인다. */
function ModelSelect({ label, value, onChange, keyedProviders, disabled }: { label: string; value: string; onChange: (v: string) => void; keyedProviders: AiProvider[]; disabled: boolean }) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label} className="max-w-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {!isAllowedModel(value) && (
          <SelectGroup>
            <SelectItem value={value} disabled>
              <SelectItemText>목록에 없는 모델: {value}</SelectItemText>
            </SelectItem>
          </SelectGroup>
        )}
        {PROVIDERS.map((provider) => {
          const keyed = keyedProviders.includes(provider);
          return (
            <SelectGroup key={provider}>
              <SelectLabel>
                {providerAiTokens(provider).name}
                {!keyed && " (키 없음)"}
              </SelectLabel>
              {MODEL_CHOICES.filter((c) => c.provider === provider).map((c) => (
                <SelectItem key={c.id} value={modelValue(c)} disabled={!keyed}>
                  <SelectItemText>{c.label}</SelectItemText>
                  <span className="text-xs text-muted-text">{c.description}</span>
                </SelectItem>
              ))}
            </SelectGroup>
          );
        })}
      </SelectContent>
    </Select>
  );
}

const ROLE_LABEL: Record<AgentRole, { name: string; hint: string }> = {
  resolver: { name: "해소 검사", hint: "중복이거나 이미 해결된 요청인지 확인해요." },
  lead: { name: "리드(인터뷰)", hint: "빠진 정보를 요청자에게 물어볼 질문을 만들어요." },
  recommender: { name: "대상 추천", hint: "처리할 그룹을 추천해요. 정하는 건 사람이에요." },
  summarizer: { name: "검토 결과 작성", hint: "제출할 때 개발자가 읽기 좋은 AI 검토 결과를 만들어요." },
  repo: { name: "레포 분석", hint: "레포 구조를 개요로 정리해요." },
};


function AgentCard({ projectId, agent, keyed, keyedProviders }: { projectId: string; agent: AdminAgent; keyed: boolean; keyedProviders: AiProvider[] }) {
  const { execute, pending, error } = useTicketAction();
  const [text, setText] = useState(agent.active.instructions);
  const label = ROLE_LABEL[agent.role];
  const [modelId, setModelId] = useState(agent.active.modelId);
  const dirty = text.trim() !== agent.active.instructions.trim() || modelId !== agent.active.modelId;

  return (
    <section aria-label={`${label.name} 에이전트`} className="flex flex-col gap-4 rounded-[14px] border border-line bg-surface p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-[17px] font-semibold">{label.name}</h3>
          <p className="text-sm text-muted-text">{label.hint}</p>
        </div>
        <span className="font-mono text-sm text-muted-text">현재 v{agent.active.version}</span>
      </div>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-muted-text">모델</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <ModelSelect label={`${label.name} 모델`} value={modelId} onChange={setModelId} keyedProviders={keyedProviders} disabled={pending} />
          {!keyed && <span className="rounded-full bg-sunken px-2 py-0.5 text-xs text-destructive">키 없음</span>}
        </dd>
        <dt className="text-muted-text">도구</dt>
        <dd>
          {agent.active.toolNames.length === 0 ? (
            <span className="text-muted-text">도구를 쓰지 않아요. 주어진 내용만 정리해요.</span>
          ) : (
            <ul aria-label={`${label.name} 도구`} className="flex flex-wrap gap-2">
              {agent.active.toolNames.map((t) => {
                const l = toolLabel(t);
                return (
                  <li key={t}>
                    <Popover>
                      <PopoverTrigger asChild>
                        <button type="button" className="rounded-full border border-line bg-sunken px-2.5 py-0.5 text-xs outline-none hover:bg-surface focus-visible:ring-[3px] focus-visible:ring-ring/50">
                          {l.name}
                        </button>
                      </PopoverTrigger>
                      <PopoverContent className="w-72 text-sm">
                        {l.description && <p>{l.description}</p>}
                        <p className="mt-2 font-mono text-[11px] text-faint">{t}</p>
                      </PopoverContent>
                    </Popover>
                  </li>
                );
              })}
            </ul>
          )}
        </dd>
        <dt className="text-muted-text">최대 단계</dt>
        <dd className="font-mono">{agent.active.maxSteps}</dd>
      </dl>
      <p className="text-xs text-faint">도구는 바꿀 수 없어요.</p>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">지시사항</span>
        <MarkdownEditor value={text} onChange={setText} projectId={projectId} label={`${label.name} 지시사항`} minHeight={200} />
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-3">
        <Button
          type="button"
          disabled={pending || !dirty || !text.trim()}
          onClick={() => void execute(() => saveAgentProfileAction(projectId, { role: agent.role, instructions: text, modelId }), { success: "새 버전으로 저장했어요." })}
        >
          {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
          저장 (새 버전)
        </Button>
        {!dirty && <span className="text-sm text-muted-text">바꾼 내용이 없어요.</span>}
      </div>
      <div>
        <h4 className="mb-2 text-sm font-medium">버전 목록</h4>
        <ol aria-label={`${label.name} 버전 목록`} className="flex flex-col divide-y divide-line rounded-[10px] border border-line">
          {agent.versions.map((v) => (
            <li key={v.id} className="px-3 py-2 text-sm">
              <details>
                <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-mono font-medium">v{v.version}</span>
                  <span className="text-muted-text">
                    {v.editorName ?? "알 수 없음"} · {formatDateTime(v.createdAt)}
                  </span>
                  {v.version === agent.active.version && <span className="rounded-full bg-sunken px-2 py-0.5 text-xs">현재</span>}
                </summary>
                <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-sunken p-3 font-mono text-xs leading-6">{v.instructions}</pre>
              </details>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

export function AgentsPanel({ projectId, agents, keyedProviders }: { projectId: string; agents: AdminAgent[]; keyedProviders: AiProvider[] }) {
  if (agents.length === 0) {
    return <p className="rounded-[14px] border border-line bg-surface p-6 text-sm text-muted-text">아직 에이전트 설정이 없어요.</p>;
  }
  return (
    <div className="flex flex-col gap-6">
      {agents.map((a) => (
        <AgentCard key={a.role} projectId={projectId} agent={a} keyed={keyedProviders.includes(a.active.modelId.split(":")[0] as AiProvider)} keyedProviders={keyedProviders} />
      ))}
    </div>
  );
}
