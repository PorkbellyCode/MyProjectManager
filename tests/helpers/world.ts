import type { Db } from "@/lib/db";
import { projects } from "@/lib/db/schema";
import type { createAuth } from "@/lib/auth";
import { ensureDefaultProfiles } from "@/lib/agents/profiles";
import { insertAiKeyUnchecked } from "@/lib/ai/keys";
import type { AiProvider } from "@/lib/db/schema";

type Auth = ReturnType<typeof createAuth>;

export async function signUp(auth: Auth, email: string, name: string) {
  return (await auth.api.signUpEmail({ body: { email, password: "password-1234", name } })).user;
}

/** Better Auth 조직 + projects 행. 만든 사람은 lead가 된다. */
export async function makeProject(
  db: Db,
  auth: Auth,
  slug: string,
  creatorId: string,
  extra: Partial<typeof projects.$inferInsert> = {},
) {
  const org = await auth.api.createOrganization({ body: { name: slug, slug, userId: creatorId } });
  const [p] = await db
    .insert(projects)
    .values({ organizationId: org!.id, name: slug, repoUrl: "https://github.com/x/y", ...extra })
    .returning();
  return { project: p, orgId: org!.id };
}

export async function addMember(auth: Auth, orgId: string, userId: string, role: "lead" | "developer" | "requester") {
  await auth.api.addMember({ body: { organizationId: orgId, userId, role } });
}

/** 기본 프로필 + 제공자 키(더미)를 넣어 AI 검토가 가능한 프로젝트로 만든다. */
export async function enableAi(db: Db, projectId: string, actorId: string, providers: AiProvider[] = ["anthropic"]) {
  await ensureDefaultProfiles(db, projectId, actorId);
  for (const provider of providers) await insertAiKeyUnchecked(db, { projectId, provider, key: "sk-test-0000-fixture", actorId });
}
