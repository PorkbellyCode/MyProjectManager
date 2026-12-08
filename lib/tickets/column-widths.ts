/**
 * 티켓 목록의 열 너비(사용자가 끌어서 바꾼 값). 이 브라우저의 localStorage에 두고 모든 프로젝트에 같이 쓴다.
 * 서버 렌더와 첫 화면이 어긋나지 않게 useSyncExternalStore로 읽는다(서버 값은 빈 객체 = 기본 폭).
 * localStorage를 못 쓰는 환경(사생활 보호 모드 등)에서는 저장 없이 이번 화면에서만 바뀐다.
 */

/** 끌어서 바꿀 수 있는 열의 기본 폭·최소 폭(px). 제목은 남는 폭을 차지하므로 없다. */
export const RESIZABLE_COLUMNS: Record<string, { size: number; min: number }> = {
  number: { size: 72, min: 64 },
  author: { size: 100, min: 72 },
  created: { size: 120, min: 112 },
  category: { size: 96, min: 72 },
  urgency: { size: 96, min: 88 },
  status: { size: 120, min: 112 },
  group: { size: 120, min: 80 },
  assignee: { size: 110, min: 88 },
};
export const MAX_COLUMN_WIDTH = 480;
/** 제목 열이 이보다 좁아지면 표가 옆으로 스크롤된다. */
export const TITLE_MIN_WIDTH = 200;

const KEY = "mpm:ticket-columns:v1";
const EMPTY: Record<string, number> = Object.freeze({}) as Record<string, number>;

/** 저장된 원문을 해석한다. 깨진 값·모르는 열·숫자 아닌 값은 버리고, 범위 밖은 [최소, MAX]로 보정한다. */
export function parseColumnWidths(raw: string | null): Record<string, number> {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  return sanitize(data);
}

function sanitize(data: unknown): Record<string, number> {
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const out: Record<string, number> = {};
  for (const [id, v] of Object.entries(data as Record<string, unknown>)) {
    const col = RESIZABLE_COLUMNS[id];
    if (!col || typeof v !== "number" || !Number.isFinite(v)) continue;
    out[id] = Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(col.min, v)));
  }
  return out;
}

function readRaw(): string | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
let cache: { raw: string | null; value: Record<string, number> } | null = null;
/** localStorage를 못 쓸 때 이번 화면에서만 쓰는 값. */
let memory: Record<string, number> | null = null;

export const columnWidthsStore = {
  subscribe(cb: () => void): () => void {
    listeners.add(cb);
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY) cb();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(cb);
      window.removeEventListener("storage", onStorage);
    };
  },
  get(): Record<string, number> {
    if (memory) return memory;
    const raw = readRaw();
    if (!cache || cache.raw !== raw) cache = { raw, value: raw ? parseColumnWidths(raw) : EMPTY };
    return cache.value;
  },
  getServer(): Record<string, number> {
    return EMPTY;
  },
  set(next: Record<string, number>): void {
    const value = sanitize(next);
    try {
      window.localStorage.setItem(KEY, JSON.stringify(value));
      memory = null;
    } catch {
      memory = value;
    }
    listeners.forEach((cb) => cb());
  },
  reset(): void {
    try {
      window.localStorage.removeItem(KEY);
      memory = null;
    } catch {
      memory = EMPTY;
    }
    listeners.forEach((cb) => cb());
  },
};
