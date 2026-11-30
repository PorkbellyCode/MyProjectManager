import { afterEach, describe, expect, test, vi } from "vitest";
import { verifyRepoToken } from "@/lib/repo/verify-token";

const URL_ = "https://github.com/acme/app";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal("fetch", fn);
  return fn;
}

describe("verifyRepoToken", () => {
  test("200은 ok이고 owner/repo 경로로 토큰을 Authorization에 실어 GET한다", async () => {
    const fn = stubFetch(async () => new Response("{}", { status: 200 }));
    expect(await verifyRepoToken(URL_, "ghp_x")).toBe("ok");
    const [url, init] = fn.mock.calls[0];
    expect(url).toBe("https://api.github.com/repos/acme/app");
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer ghp_x");
  });

  test.each([
    [401, "rejected"],
    [403, "rejected"],
    [404, "rejected"],
    [500, "unavailable"],
    [429, "unavailable"],
  ] as const)("%i는 %s", async (status, expected) => {
    stubFetch(async () => new Response("{}", { status }));
    expect(await verifyRepoToken(URL_, "t")).toBe(expected);
  });

  test("네트워크 오류는 unavailable", async () => {
    stubFetch(async () => {
      throw new Error("boom");
    });
    expect(await verifyRepoToken(URL_, "t")).toBe("unavailable");
  });

  test("지원하지 않는 주소는 rejected", async () => {
    stubFetch(async () => new Response("{}", { status: 200 }));
    expect(await verifyRepoToken("https://example.com/x", "t")).toBe("rejected");
  });
});
