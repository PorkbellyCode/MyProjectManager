"use client";

import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from "@/components/ui/command";
import type { TargetOptions } from "@/lib/tickets/detail";
import { ASSIGNEE_NONE, GROUP_MINE, GROUP_NONE } from "@/lib/tickets/views";
import { cn } from "@/lib/utils";

const TRIGGER =
  "inline-flex max-w-[220px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] pointer-coarse:min-h-11 pointer-coarse:px-3.5 transition-[background-color,border-color,color] duration-[120ms] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40";
const triggerTone = (on: boolean) => (on ? "border-brand bg-brand/10 text-text" : "border-line text-muted-text hover:bg-sunken");

function Item({ label, sub, selected, onSelect }: { label: string; sub?: string; selected: boolean; onSelect: () => void }) {
  return (
    <CommandItem value={`${label} ${sub ?? ""}`} onSelect={onSelect} className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm">
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{label}</span>
        {sub && <span className="truncate text-xs text-faint">{sub}</span>}
      </span>
      <Check className={cn("size-4 text-brand", selected ? "opacity-100" : "opacity-0")} aria-hidden />
    </CommandItem>
  );
}

/**
 * 그룹 필터(여러 개 선택). 맨 위 "내 그룹"(내가 속한 그룹이 있을 때만), 그다음 그룹들, 맨 아래 "미배정".
 * 고르는 동안 열려 있고, 값은 바로 URL에 반영된다.
 */
export function GroupFilter({
  value,
  onChange,
  groups,
  hasMyGroups,
}: {
  value: readonly string[];
  onChange: (next: string[]) => void;
  groups: TargetOptions["groups"];
  hasMyGroups: boolean;
}) {
  const [open, setOpen] = useState(false);
  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  const names = value.map((v) => (v === GROUP_MINE ? "내 그룹" : v === GROUP_NONE ? "미배정" : (groups.find((g) => g.id === v)?.name ?? "없는 그룹")));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={value.length ? `그룹: ${names.join(", ")}` : "그룹"} className={cn(TRIGGER, triggerTone(value.length > 0))}>
          <span className="text-xs text-faint">그룹</span>
          <span className="truncate">{value.length ? names.join(", ") : "전체"}</span>
          <ChevronDown className="size-3.5 shrink-0 text-faint" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[260px] p-0">
        <Command>
          <CommandInput placeholder="그룹 찾기" aria-label="그룹 찾기" />
          <CommandList>
            <CommandEmpty>찾는 그룹이 없어요.</CommandEmpty>
            {hasMyGroups && (
              <CommandGroup>
                <Item label="내 그룹" sub="내가 속한 그룹 모두" selected={value.includes(GROUP_MINE)} onSelect={() => toggle(GROUP_MINE)} />
              </CommandGroup>
            )}
            {groups.length > 0 && (
              <CommandGroup heading="그룹">
                {groups.map((g) => (
                  <Item key={g.id} label={g.name} selected={value.includes(g.id)} onSelect={() => toggle(g.id)} />
                ))}
              </CommandGroup>
            )}
            <CommandSeparator />
            <CommandGroup>
              <Item label="미배정" sub="그룹도 담당자도 없는 티켓" selected={value.includes(GROUP_NONE)} onSelect={() => toggle(GROUP_NONE)} />
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * 사람 필터(하나만 선택). 담당자·요청자에 쓴다. 다시 고르면 풀린다.
 * noneOption(담당자 필터)이면 맨 위에 "미배정"(담당자가 없는 티켓, 그룹 큐 포함)이 있다. 그룹 필터의 "미배정"(그룹도 담당자도 없음)과 같이 걸 수 있다.
 */
export function PersonFilter({
  label,
  value,
  onChange,
  people,
  noneOption = false,
}: {
  label: string;
  value: string | null;
  onChange: (next: string | null) => void;
  people: TargetOptions["people"];
  noneOption?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const name = !value ? null : noneOption && value === ASSIGNEE_NONE ? "미배정" : (people.find((p) => p.id === value)?.name ?? "알 수 없음");
  const pick = (id: string) => {
    onChange(id === value ? null : id);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={name ? `${label}: ${name}` : label} className={cn(TRIGGER, triggerTone(!!value))}>
          <span className="text-xs text-faint">{label}</span>
          <span className="truncate">{name ?? "전체"}</span>
          <ChevronDown className="size-3.5 shrink-0 text-faint" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[240px] p-0">
        <Command>
          <CommandInput placeholder={`${label} 찾기`} aria-label={`${label} 찾기`} />
          <CommandList>
            <CommandEmpty>찾는 사람이 없어요.</CommandEmpty>
            {value && (
              <CommandGroup>
                <Item label="전체" sub="필터 풀기" selected={false} onSelect={() => pick(value)} />
              </CommandGroup>
            )}
            {noneOption && (
              <>
                <CommandGroup>
                  <Item label="미배정" sub="담당자가 없는 티켓, 그룹 큐 포함" selected={value === ASSIGNEE_NONE} onSelect={() => pick(ASSIGNEE_NONE)} />
                </CommandGroup>
                <CommandSeparator />
              </>
            )}
            <CommandGroup>
              {people.map((p) => (
                <Item key={p.id} label={p.name} selected={value === p.id} onSelect={() => pick(p.id)} />
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
