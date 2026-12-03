"use client";

import { useId, useState } from "react";
import { Check, ChevronsUpDown, User, Users } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { AiLabel, aiScopeStyle } from "@/components/review/ai-frame";
import { AiIcon } from "@/components/review/ai-icon";
import type { TargetOptions } from "@/lib/tickets/detail";
import type { Target } from "@/lib/tickets/targets";
import { describeTarget, groupsOfUser, peopleInGroup, pickGroup, pickUser } from "@/lib/tickets/target-label";
import { cn } from "@/lib/utils";

export type TargetRecommendation = { target: Target; reason: string; provider?: string | null };

const ROLE_LABEL = { lead: "리드", developer: "개발자", requester: "요청자" } as const;

type Option = { id: string; text: string; sub?: string };

/** 검색되는 드롭다운 하나. 맨 위 "선택 안 함"으로 비울 수 있다. */
function Combo({
  id,
  label,
  icon: Icon,
  value,
  valueText,
  options,
  emptyText,
  placeholder,
  recommendedId,
  provider,
  onPick,
  disabled,
  invalid,
  describedBy,
}: {
  id?: string;
  label: string;
  icon: typeof User;
  value: string | null;
  valueText: string | null;
  options: Option[];
  emptyText: string;
  placeholder: string;
  recommendedId: string | null;
  provider?: string | null;
  onPick: (id: string | null) => void;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const labelId = useId();
  const pick = (v: string | null) => {
    onPick(v);
    setOpen(false);
  };
  const badge = (
    <span className="ai-scope inline-flex shrink-0 items-center gap-1 rounded-full bg-ai-tint px-2 py-0.5 text-xs font-medium text-ai-text" style={aiScopeStyle(provider)}>
      <AiIcon className="size-3" />
      추천
    </span>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span id={labelId} className="text-[13px] text-muted-text">
        {label}
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            role="combobox"
            aria-labelledby={labelId}
            aria-expanded={open}
            aria-controls={listId}
            aria-haspopup="listbox"
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            disabled={disabled}
            className="flex h-11 w-full items-center gap-2.5 rounded-[10px] border border-line bg-surface px-3 text-left text-[15px] outline-none transition-[border-color,box-shadow] duration-[120ms] hover:border-faint/60 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-50 aria-invalid:border-destructive"
          >
            <Icon className="size-4 shrink-0 text-faint" aria-hidden />
            <span className={cn("min-w-0 flex-1 truncate", !valueText && "text-faint")}>{valueText ?? "선택 안 함"}</span>
            {value && value === recommendedId && badge}
            <ChevronsUpDown className="size-4 shrink-0 text-faint" aria-hidden />
          </button>
        </PopoverTrigger>
        <PopoverContent id={listId} align="start" collisionPadding={{ top: 72, bottom: 12, left: 12, right: 12 }} className="w-[var(--radix-popover-trigger-width)] min-w-[240px] p-0">
          <Command>
            <CommandInput placeholder={placeholder} aria-label={placeholder} />
            <CommandList>
              <CommandEmpty>{emptyText}</CommandEmpty>
              <CommandGroup>
                <CommandItem value="선택 안 함 __none" onSelect={() => pick(null)} className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm text-muted-text">
                  <span className="flex-1">선택 안 함</span>
                  <Check className={cn("size-4 text-brand", value === null ? "opacity-100" : "opacity-0")} aria-hidden />
                </CommandItem>
                {options.map((o) => (
                  <CommandItem key={o.id} value={`${o.text} ${o.sub ?? ""} ${o.id}`} onSelect={() => pick(o.id)} className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{o.text}</span>
                      {o.sub && <span className="truncate text-xs text-faint">{o.sub}</span>}
                    </span>
                    {o.id === recommendedId && badge}
                    <Check className={cn("size-4 text-brand", value === o.id ? "opacity-100" : "opacity-0")} aria-hidden />
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * 담당 그룹 · 담당자 고르기(둘 다 선택 사항).
 * - 담당자를 고르면: 소속 그룹이 하나면 그룹 자동 선택, 여럿이면 그룹 목록이 그 그룹들로 좁혀지고 빈 값.
 * - 그룹을 먼저 고르면: 담당자 목록이 그 그룹원으로 좁혀진다.
 * 추천이 있으면 해당 항목에 AI 표시를 하고 아래에 이유 한 줄을 보인다.
 */
export function AssigneePicker({
  id,
  value,
  onChange,
  options,
  recommended,
  disabled,
  invalid,
}: {
  id?: string;
  value: Target;
  onChange: (t: Target) => void;
  options: TargetOptions;
  recommended?: TargetRecommendation | null;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const reasonId = useId();
  const names = describeTarget(value, options);
  const rec = recommended && recommended.reason && (recommended.target.groupId || recommended.target.userId) ? recommended : null;
  const groupOptions = groupsOfUser(options, value.userId).map((g) => ({ id: g.id, text: g.name, sub: g.scope || undefined }));
  const peopleOptions = peopleInGroup(options, value.groupId).map((p) => ({ id: p.id, text: p.name, sub: ROLE_LABEL[p.role] }));
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <Combo
          id={id}
          label="담당 그룹"
          icon={Users}
          value={value.groupId}
          valueText={names.group}
          options={groupOptions}
          emptyText="고를 수 있는 그룹이 없어요."
          placeholder="그룹 검색"
          recommendedId={rec?.target.groupId ?? null}
          provider={rec?.provider}
          onPick={(g) => onChange(pickGroup(options, value, g))}
          disabled={disabled}
          invalid={invalid}
          describedBy={rec ? reasonId : undefined}
        />
        <Combo
          id={id ? `${id}-user` : undefined}
          label="담당자"
          icon={User}
          value={value.userId}
          valueText={names.person}
          options={peopleOptions}
          emptyText="고를 수 있는 사람이 없어요."
          placeholder="사람 검색"
          recommendedId={rec?.target.userId ?? null}
          provider={rec?.provider}
          onPick={(u) => onChange(pickUser(options, value, u))}
          disabled={disabled}
          invalid={invalid}
          describedBy={rec ? reasonId : undefined}
        />
      </div>
      {rec && (
        <p id={reasonId} className="ai-scope flex flex-wrap items-baseline gap-x-2 text-[13px] leading-[1.6] text-muted-text" style={aiScopeStyle(rec.provider)}>
          <AiLabel provider={rec.provider} suffix="추천" className="text-[13px]" />
          <span>{rec.reason}</span>
        </p>
      )}
    </div>
  );
}
