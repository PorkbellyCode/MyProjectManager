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
import { AGENT_ROLE_LABEL, agentAnchorId } from "@/lib/agents/role-labels";
import type { AiProvider } from "@/lib/db/schema";
import { formatDate, formatDateTime } from "@/lib/datetime";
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

function AgentCard({ projectId, agent, keyed, keyedProviders }: { projectId: string; agent: AdminAgent; keyed: boolean; keyedProviders: AiProvider[] }) {
  const { execute, pending, error } = useTicketAction();
  const [text, setText] = useState(agent.active.instructions);
  const label = AGENT_ROLE_LABEL[agent.role];
  const [modelId, setModelId] = useState(agent.active.modelId);
  const dirty = text.trim() !== agent.active.instructions.trim() || modelId !== agent.active.modelId;

  return (
    <section id={agentAnchorId(agent.role)} aria-label={`${label.name} 에이전트`} className="flex flex-col gap-4 scroll-mt-24 rounded-[14px] border border-line bg-surface p-6 target:ring-2 target:ring-ring/50">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="text-[17px] font-semibold">{label.name}</h3>
          <p className="text-sm text-muted-text">{label.hint}</p>
          <p className="mt-1 text-xs text-muted-text">
            작성 {formatDate(agent.createdAt)}
            {agent.updated && ` · 수정 ${formatDateTime(agent.updated.at)} · 수정자 ${agent.updated.editorName ?? "알 수 없음"}`}
          </p>
        </div>
        <span className="font-mono text-sm text-muted-text">현재 v{agent.active.version}</span>
      </div>
      {/* 속성 줄 높이를 모두 같게(드롭다운 높이 기준 40px) */}
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr] [&>dt]:flex [&>dt]:min-h-10 [&>dt]:items-center [&>dd]:flex [&>dd]:min-h-10 [&>dd]:items-center">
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
      </dl>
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
          저장
        </Button>
        {!dirty && <span className="text-sm text-muted-text">바꾼 내용이 없어요.</span>}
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
