"use client";

import { useId, useState } from "react";
import { Check } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { cn } from "@/lib/utils";

export type PickOption = { id: string; label: string; sub?: string };

/**
 * 검색되는 다중 선택 목록. 멤버 표의 그룹 [+](멤버 → 그룹)와 그룹 카드의 "그룹원 편집"(그룹 → 멤버)이 함께 쓴다.
 * 항목을 고를 때마다 onToggle이 불리고(바로 저장), 목록은 닫히지 않아 여러 개를 이어서 고를 수 있다.
 * 키보드: 열고 화살표로 이동, Enter로 넣고 빼기, Esc로 닫기.
 */
export function GroupPicker({
  label,
  searchLabel,
  empty,
  options,
  selected,
  onToggle,
  disabled,
  triggerClassName,
  children,
}: {
  /** 여는 버튼의 접근 가능한 이름(예: "박개발 그룹 고르기") */
  label: string;
  /** 검색 칸 이름·안내(예: "그룹 검색") */
  searchLabel: string;
  /** 고를 수 있는 항목이 없을 때 */
  empty: string;
  options: PickOption[];
  selected: readonly string[];
  onToggle: (id: string, on: boolean) => void;
  disabled?: boolean;
  triggerClassName?: string;
  /** 여는 버튼 안의 내용 */
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          disabled={disabled}
          className={cn(
            "inline-flex items-center gap-1 rounded-full border border-dashed border-line text-[13px] text-muted-text outline-none transition-colors hover:border-faint hover:text-text focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:pointer-events-none disabled:opacity-50",
            triggerClassName,
          )}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent id={listId} align="start" collisionPadding={{ top: 72, bottom: 12, left: 12, right: 12 }} className="w-[280px] p-0">
        <Command>
          <CommandInput placeholder={searchLabel} aria-label={searchLabel} />
          <CommandList aria-multiselectable="true">
            <CommandEmpty>{options.length === 0 ? empty : "찾는 항목이 없어요."}</CommandEmpty>
            {options.length > 0 && (
              <CommandGroup>
                {options.map((o) => {
                  const on = selected.includes(o.id);
                  return (
                    <CommandItem
                      key={o.id}
                      value={`${o.label} ${o.sub ?? ""} ${o.id}`}
                      data-checked={on || undefined}
                      onSelect={() => onToggle(o.id, !on)}
                      className="flex items-center gap-2.5 rounded-md px-2 py-2 text-sm"
                    >
                      <span
                        aria-hidden
                        className={cn(
                          "grid size-4 shrink-0 place-items-center rounded-[4px] border",
                          on ? "border-brand bg-brand text-white" : "border-line bg-surface",
                        )}
                      >
                        {on && <Check className="size-3" />}
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{o.label}</span>
                        {o.sub && <span className="truncate text-xs text-faint">{o.sub}</span>}
                      </span>
                      <span className="sr-only">{on ? "(선택됨)" : "(선택 안 됨)"}</span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
