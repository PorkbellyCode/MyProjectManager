import { env } from "@/lib/env";
import { parseRepoUrl } from "./sources/github";

export type RepoTokenResult = "ok" | "rejected" | "unavailable";

/**
 * 토큰으로 레포 메타를 읽을 수 있는지 확인한다(`GET /repos/{owner}/{repo}`, 10초).
 * 401·403·404(토큰이 이 레포를 못 보면 GitHub는 404를 준다)는 거절, 그 밖의 실패는 확인 불가. 응답 본문은 읽지 않는다.
 */
export async function verifyRepoToken(repoUrl: string, token: string): Promise<RepoTokenResult> {
  if (env.MPM_FAKE_AI === "1") return token.startsWith("fake-") ? "ok" : "rejected";
  let target: { owner: string; repo: string };
  try {
    target = parseRepoUrl(repoUrl);
  } catch {
    return "rejected";
  }
  try {
    const res = await fetch(`https://api.github.com/repos/${target.owner}/${target.repo}`, {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status >= 200 && res.status < 300) return "ok";
    if (res.status === 401 || res.status === 403 || res.status === 404) return "rejected";
    return "unavailable";
  } catch {
    return "unavailable";
  }
}
