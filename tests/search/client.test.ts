import { afterEach, describe, expect, test, vi } from "vitest";
import { createSearchClient, warmSearchService } from "@/lib/search/client";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createSearchClient", () => {
  test("URL·토큰이 없으면 요청 없이 항상 null", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const c = createSearchClient({ url: undefined, token: undefined, fetch });
    expect(await c.analyze(["날짜가 바뀌어요"])).toBeNull();
    expect(await c.embed(["날짜"], "query")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  test("응답이 timeoutMs보다 늦으면 null (throw 안 함)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // 3초 뒤에야 응답하지만 abort 신호가 오면 바로 거절한다(실제 fetch처럼).
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          const t = setTimeout(() => resolve(json({ tokens: [["x"]] })), 3000);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const c = createSearchClient({ url: "http://search.test", token: "tok", timeoutMs: 50, fetch });
    const started = Date.now();
    expect(await c.analyze(["a"])).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  test("HTTP 500이면 null", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ detail: "boom" }, 500));
    const c = createSearchClient({ url: "http://search.test", token: "tok", fetch });
    expect(await c.analyze(["a"])).toBeNull();
    expect(await c.embed(["a"], "query")).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  test("네트워크 오류면 null", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new TypeError("fetch failed");
    });
    const c = createSearchClient({ url: "http://search.test", token: "tok", fetch });
    expect(await c.embed(["a"], "passage")).toBeNull();
  });

  test("정상 응답이면 값을 돌려주고, 토큰·kind를 보내며 긴 텍스트는 8,000자로 자른다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) =>
      String(url).endsWith("/analyze")
        ? json({ tokens: [["날짜", "바뀌"]] })
        : json({ model: "m-1", dim: 3, vectors: [[1, 0, 0]] }),
    );
    const c = createSearchClient({ url: "http://search.test/", token: "tok", fetch });
    expect(await c.analyze(["날짜가 바뀌어요"])).toEqual([["날짜", "바뀌"]]);
    expect(await c.embed(["x".repeat(9000)], "query")).toEqual({ model: "m-1", vectors: [[1, 0, 0]] });

    const [aUrl, aInit] = fetch.mock.calls[0];
    expect(aUrl).toBe("http://search.test/analyze");
    expect(new Headers(aInit?.headers).get("authorization")).toBe("Bearer tok");
    const [eUrl, eInit] = fetch.mock.calls[1];
    expect(eUrl).toBe("http://search.test/embed");
    const body = JSON.parse(String(eInit?.body)) as { texts: string[]; kind: string };
    expect(body.kind).toBe("query");
    expect(body.texts[0]).toHaveLength(8000);
  });

  test("응답 모양이 이상하면 null", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ nope: true }));
    const c = createSearchClient({ url: "http://search.test", token: "tok", fetch });
    expect(await c.analyze(["a"])).toBeNull();
    expect(await c.embed(["a"], "query")).toBeNull();
  });
});

describe("warmSearchService (명령 팔레트를 열 때 미리 깨우기)", () => {
  test("설정이 없으면 요청하지 않는다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    await warmSearchService({ url: undefined, fetch });
    expect(fetch).not.toHaveBeenCalled();
  });

  test("설정이 있으면 토큰 없이 GET /health를 부른다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => json({ ok: true }));
    await warmSearchService({ url: "http://search.test/", fetch });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("http://search.test/health");
    expect(init?.method ?? "GET").toBe("GET");
    expect(JSON.stringify(init?.headers ?? {})).not.toContain("authorization");
  });

  test("실패해도 던지지 않는다", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => {
      throw new Error("down");
    });
    await expect(warmSearchService({ url: "http://search.test", fetch })).resolves.toBeUndefined();
  });
});
