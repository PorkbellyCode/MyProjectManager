import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
import { getAdminAccess } from "@/lib/projects/admin-access";
import { listUserProjects } from "@/lib/projects/queries";
import { getPreferences } from "@/lib/preferences/service";
import { countUnread } from "@/lib/notifications/queries";
import { accentPair, accentStyleText, onAccent, pickAccent, providerAiTokens, providerPalette } from "@/lib/theme/accent";
import { TopBar } from "./top-bar";

export const LAST_PROJECT_COOKIE = "mpm-project";

/**
 * 로그인한 사용자의 화면 틀. 테마와 강조색을 사용자 설정(user_preferences)과 프로젝트 설정에서 서버가 정해
 * 래퍼의 CSS 변수로 내보내므로 새로고침해도 깜빡이지 않는다.
 * projectId가 있으면 그 프로젝트(멤버가 아니면 404), 없으면 마지막으로 연 프로젝트 → 첫 프로젝트.
 * 요청 시점 데이터를 읽으므로 호출하는 쪽이 Suspense 안에서 렌더해야 한다.
 */
export async function AppShell({ projectId, children }: { projectId?: string; children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const [projects, prefs, unread] = await Promise.all([
    listUserProjects(db, user.id),
    getPreferences(db, user.id),
    countUnread(db, user.id),
  ]);

  let current = projectId ? projects.find((p) => p.id === projectId) : undefined;
  if (projectId && !current) notFound();
  if (!current) {
    const last = (await cookies()).get(LAST_PROJECT_COOKIE)?.value;
    current = projects.find((p) => p.id === last) ?? projects[0];
  }

  const adminAccess = current ? await getAdminAccess(db, current.id, user.id) : null;
  const showAdmin = (adminAccess?.sections.length ?? 0) > 0;

  const provider = current?.defaultProvider ?? "anthropic";
  const projectAccent = pickAccent({ override: null, projectDefault: current?.accentDefault, provider });
  const accent = pickAccent({ override: prefs.accentOverride, projectDefault: current?.accentDefault, provider });
  const base = accentPair(projectAccent);

  // 포털(팝오버, 다이얼로그, 토스트)은 래퍼 밖에 그려지므로 변수는 html에 둔다.
  // 본문 안의 <style>이라 서버 HTML에 그대로 실려 첫 페인트부터 적용된다.
  const styleText = accentStyleText(accent, provider);

  return (
    <div
      data-shell
      data-theme={prefs.theme === "system" ? undefined : prefs.theme}
      className="accent-scope flex min-h-screen flex-col bg-bg text-text"
    >
      <style id="mpm-accent" dangerouslySetInnerHTML={{ __html: styleText }} />
      <a
        href="#main"
        className="sr-only rounded-lg border border-brand bg-surface text-sm font-medium text-text focus:not-sr-only focus:fixed focus:left-4 focus:top-2.5 focus:z-50 focus:px-4 focus:py-2"
      >
        본문으로 건너뛰기
      </a>
      <TopBar
        user={{ name: user.name, email: user.email }}
        projects={projects.map((p) => ({ id: p.id, name: p.name }))}
        current={current ? { id: current.id, name: current.name, role: current.role, showAdmin } : null}
        unread={unread}
        theme={prefs.theme}
        accentOverride={prefs.accentOverride}
        projectAccent={{
          light: base.light,
          dark: base.dark,
          onLight: onAccent(base.light),
          onDark: onAccent(base.dark),
          providerName: providerAiTokens(provider).name,
          label: providerPalette(provider).accent,
        }}
      />
      <main id="main" className="flex flex-1 flex-col">
        {children}
      </main>
    </div>
  );
}

/** Suspense fallback: 상단 바 자리만 잡아 둔다. */
export function ShellSkeleton() {
  return (
    <div className="accent-scope flex min-h-screen flex-col bg-bg" aria-busy="true">
      <div className="h-[var(--header-h)] border-b border-line bg-surface" />
    </div>
  );
}
