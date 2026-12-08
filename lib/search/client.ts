import { env } from "@/lib/env";

/**
 * 검색 서비스(services/search) 클라이언트.
 * 실패(설정 없음·타임아웃·HTTP 오류·네트워크 오류·이상한 응답)는 모두 `null`로 돌려준다. throw하지 않는다.
 * 부르는 쪽은 `null`이면 형태소·임베딩 없이 DB만으로 검색한다.
 */
export type SearchClient = {
  /**
   * 서비스 설정(URL·토큰)이 있는가. `false`면 요청 없이 항상 `null`을 주는 no-op 클라이언트다.
   * 색인 작업이 "설정 안 함"(재시도해도 소용없음)과 "설정했는데 실패"(재시도 대상)를 가르는 데 쓴다. 없으면(`undefined`) 켜진 것으로 본다.
   */
  readonly enabled?: boolean;
  analyze(texts: string[]): Promise<string[][] | null>;
  embed(texts: string[], kind: "query" | "passage"): Promise<{ model: string; vectors: number[][] } | null>;
};

export type SearchClientOptions = {
  url?: string;
  token?: string;
  /** 기본 2초(검색용). 색인 작업은 더 길게 잡는다. */
  timeoutMs?: number;
  fetch?: typeof fetch;
};

/** 서비스가 받는 텍스트 한 개의 최대 길이. 넘으면 422라 미리 자른다. */
export const MAX_TEXT_CHARS = 8_000;
const DEFAULT_TIMEOUT_MS = 2_000;

const isStringMatrix = (v: unknown): v is string[][] =>
  Array.isArray(v) && v.every((row) => Array.isArray(row) && row.every((x) => typeof x === "string"));
const isNumberMatrix = (v: unknown): v is number[][] =>
  Array.isArray(v) && v.every((row) => Array.isArray(row) && row.every((x) => typeof x === "number" && Number.isFinite(x)));

/**
 * 옵션에 키가 있으면(값이 undefined여도) 그 값을, 없으면 환경 변수를 쓴다.
 * URL·토큰 중 하나라도 없으면 요청 없이 항상 `null`을 돌려주는 클라이언트가 된다.
 */
export function createSearchClient(opts: SearchClientOptions = {}): SearchClient {
  const url = "url" in opts ? opts.url : env.SEARCH_SERVICE_URL;
  const token = "token" in opts ? opts.token : env.SEARCH_SERVICE_TOKEN;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = opts.fetch ?? globalThis.fetch;

  if (!url || !token) {
    return { enabled: false, analyze: async () => null, embed: async () => null };
  }
  const base = url.replace(/\/+$/, "");

  async function post(path: string, body: unknown): Promise<unknown> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await doFetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        console.warn(`[search] ${path} 실패: HTTP ${res.status}`);
        return null;
      }
      return await res.json();
    } catch (err) {
      const reason = ctrl.signal.aborted ? `${timeoutMs}ms 타임아웃` : err instanceof Error ? err.message : String(err);
      console.warn(`[search] ${path} 실패: ${reason}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  const clip = (texts: string[]) => texts.map((t) => t.slice(0, MAX_TEXT_CHARS));

  return {
    enabled: true,
    async analyze(texts) {
      const data = await post("/analyze", { texts: clip(texts) });
      if (data === null) return null;
      const tokens = (data as { tokens?: unknown }).tokens;
      if (!isStringMatrix(tokens) || tokens.length !== texts.length) {
        console.warn("[search] /analyze 실패: 응답 모양이 달라요");
        return null;
      }
      return tokens;
    },
    async embed(texts, kind) {
      const data = await post("/embed", { texts: clip(texts), kind });
      if (data === null) return null;
      const { model, vectors } = data as { model?: unknown; vectors?: unknown };
      if (typeof model !== "string" || !isNumberMatrix(vectors) || vectors.length !== texts.length) {
        console.warn("[search] /embed 실패: 응답 모양이 달라요");
        return null;
      }
      return { model, vectors };
    },
  };
}

/**
 * 서비스를 미리 깨운다(명령 팔레트를 열 때). 0대로 멈춰 있던 머신이 첫 검색 전에 일어나게 `GET /health`만 부른다.
 * 토큰을 붙이지 않는다(/health는 인증이 없다). URL이 없으면 아무것도 안 한다. 결과는 버리고, 절대 던지지 않는다.
 * 기다리는 시간은 깨어나는 시간을 넉넉히 덮도록 길게 잡는다(응답 뒤 after()에서 돌리므로 사용자는 기다리지 않는다).
 */
export async function warmSearchService(opts: { url?: string; fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<void> {
  const url = "url" in opts ? opts.url : env.SEARCH_SERVICE_URL;
  if (!url) return;
  const doFetch = opts.fetch ?? globalThis.fetch;
  try {
    const res = await doFetch(`${url.replace(/\/+$/, "")}/health`, { method: "GET", signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) });
    await res.body?.cancel();
  } catch {
    // 깨우기는 덤이다: 실패해도 검색은 평소처럼 대체 경로로 동작한다.
  }
}

let cachedDefault: SearchClient | undefined;
/** 환경 변수로 만든 기본 클라이언트(검색용 2초 타임아웃). 처음 쓸 때 만든다. */
export const defaultSearchClient: SearchClient = {
  get enabled() {
    return (cachedDefault ??= createSearchClient()).enabled;
  },
  analyze: (texts) => (cachedDefault ??= createSearchClient()).analyze(texts),
  embed: (texts, kind) => (cachedDefault ??= createSearchClient()).embed(texts, kind),
};
