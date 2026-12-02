import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "@/lib/db/schema";
import type { Db } from "@/lib/db";
import { createAuth } from "@/lib/auth";
import { ensureDefaultProfiles, getActiveProfile } from "@/lib/agents/profiles";
import { insertAiKeyUnchecked } from "@/lib/ai/keys";
import { setGroupMembers, upsertGroup } from "@/lib/groups/service";
import { aiJudgments, ticketEvents, ticketSummaries } from "@/lib/db/schema";
import type { Target } from "@/lib/tickets/targets";
import type { Urgency } from "@/lib/db/schema/tickets";
import { createDraft, getActorCtx, performAction } from "@/lib/tickets/service";
import { seedDemo } from "@/lib/demo/seed";
import { DEMO_PROJECT_NAME, DEMO_REPO_URL } from "@/lib/demo/seed-data";
import { seedAnsweredInterview } from "../../tests/helpers/interview";
import { addMember, makeProject, signUp } from "../../tests/helpers/world";
import { E2E_DATABASE_URL, E2E_DB_NAME, E2E_PORT, PG_ADMIN_URL, e2eEnv } from "./env";

export const SEED_FILE = path.resolve(__dirname, "../.seed.json");
export const PASSWORD = "password-1234";

export type E2eSeed = {
  password: string;
  lead: { id: string; email: string; name: string };
  dev: { id: string; email: string; name: string };
  /** 기본 제공자 anthropic (리드: lead, 개발자: dev) */
  claudeProject: { id: string; name: string };
  /** 기본 제공자 google (리드: lead) */
  geminiProject: { id: string; name: string };
  /** 요청자(최현업). demoProject에만 속한다. */
  req: { id: string; email: string; name: string };
  /** AI 검토를 쓰는 데모 프로젝트(isDemo, anthropic). 리드: lead, 개발자: dev, 요청자: req. 그룹은 이름순으로 백엔드, 프론트엔드. */
  demoProject: { id: string; name: string };
  groups: { backend: { id: string; name: string }; frontend: { id: string; name: string } };
  /** demoProject에 이미 제출된(그룹 큐) 티켓. 중복 확인의 후보가 된다. */
  origin: { id: string; number: number; title: string };
  /** 개발자 화면(Task 15): demoProject의 개발자 둘. fe는 프론트엔드, be는 백엔드 그룹이고 둘 다 플랫폼 그룹이다. */
  fe: { id: string; email: string; name: string };
  be: { id: string; email: string; name: string };
  platform: { id: string; name: string };
};

/** 새 E2E 데이터베이스를 만들고 마이그레이션한 뒤, 서비스/Better Auth API로 사용자와 프로젝트를 만든다(R4). */
export async function seedE2e(): Promise<E2eSeed> {
  const admin = new Pool({ connectionString: PG_ADMIN_URL });
  await admin.query(`drop database if exists ${E2E_DB_NAME} with (force)`);
  await admin.query(`create database ${E2E_DB_NAME}`);
  await admin.end();

  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 4 });
  const db = drizzle(pool, { schema }) as unknown as Db;
  await migrate(drizzle(pool, { schema }), { migrationsFolder: path.resolve(__dirname, "../../drizzle") });

  const auth = createAuth(db);
  const lead = await signUp(auth, "lead@e2e.test", "이리드");
  const dev = await signUp(auth, "dev@e2e.test", "박개발");

  const claude = await makeProject(db, auth, "e2e-claude", lead.id, { name: "Workwrap", defaultProvider: "anthropic" });
  await addMember(auth, claude.orgId, dev.id, "developer");
  const gemini = await makeProject(db, auth, "e2e-gemini", lead.id, { name: "Gemini 팀", defaultProvider: "google" });
  // 실제 프로젝트는 만들 때 기본 프로필이 생긴다. 시드도 같게 해서 AI 준비 상태 판단이 프로필을 읽을 수 있게 한다(키는 없음).
  await ensureDefaultProfiles(db, claude.project.id, lead.id);
  await ensureDefaultProfiles(db, gemini.project.id, lead.id);

  // 요청자 화면(Task 14): AI 검토를 쓰는 데모 프로젝트, 그룹 둘, 이미 제출된 티켓 하나.
  const req = await signUp(auth, "req@e2e.test", "최현업");
  const demo = await makeProject(db, auth, "e2e-demo", lead.id, { name: "Workwrap 데모", defaultProvider: "anthropic", isDemo: true });
  await addMember(auth, demo.orgId, dev.id, "developer");
  await addMember(auth, demo.orgId, req.id, "requester");
  await ensureDefaultProfiles(db, demo.project.id, lead.id);
  // AI 사용 가능 여부는 키 유무로 정해진다. 가짜 모드(MPM_FAKE_AI)는 `fake-` 키를 받아들인다.
  await insertAiKeyUnchecked(db, { projectId: demo.project.id, provider: "anthropic", key: "fake-e2e-demo-0000", actorId: lead.id });
  const backend = await upsertGroup(db, { projectId: demo.project.id, name: "백엔드", scopeDescription: "API, 요약 생성, 저장", repoTags: ["server"] });
  const frontend = await upsertGroup(db, { projectId: demo.project.id, name: "프론트엔드", scopeDescription: "화면, 입력, 표시", repoTags: ["web"] });
  // 개발자 화면(Task 15): 그룹에 속한 개발자 둘과, 둘이 함께 속한 그룹 하나(이름순으로 백엔드·프론트엔드 뒤).
  const fe = await signUp(auth, "fe@e2e.test", "김프론트");
  const be = await signUp(auth, "be@e2e.test", "정백엔드");
  await addMember(auth, demo.orgId, fe.id, "developer");
  await addMember(auth, demo.orgId, be.id, "developer");
  const platform = await upsertGroup(db, { projectId: demo.project.id, name: "플랫폼", scopeDescription: "공통 설정, 배포", repoTags: [] });
  await setGroupMembers(db, frontend.id, [fe.id]);
  await setGroupMembers(db, backend.id, [be.id]);
  await setGroupMembers(db, platform.id, [fe.id, be.id]);

  const draft = await createDraft(db, {
    projectId: demo.project.id,
    authorId: lead.id,
    title: "오늘 요약에 같은 작업이 두 번 나와요",
    body: "하루 요약을 만들면 '로그인 버그 수정'이 '오늘 한 일'에 두 번 들어가 있어요.",
    category: "defect",
    urgency: "high",
  });
  // 작업 큐(after)를 거치지 않도록 서비스로 바로 제출한다.
  await performAction(db, {
    ticketId: draft.id,
    expectedVersion: draft.version,
    action: { type: "submit", target: { kind: "group", groupId: backend.id } },
    actor: await getActorCtx(db, demo.project.id, lead.id),
  });

  await pool.end();
  const seed: E2eSeed = {
    password: PASSWORD,
    lead: { id: lead.id, email: lead.email, name: lead.name },
    dev: { id: dev.id, email: dev.email, name: dev.name },
    claudeProject: { id: claude.project.id, name: claude.project.name },
    geminiProject: { id: gemini.project.id, name: gemini.project.name },
    req: { id: req.id, email: req.email, name: req.name },
    demoProject: { id: demo.project.id, name: demo.project.name },
    groups: { backend: { id: backend.id, name: backend.name }, frontend: { id: frontend.id, name: frontend.name } },
    origin: { id: draft.id, number: draft.number, title: draft.title },
    fe: { id: fe.id, email: fe.email, name: fe.name },
    be: { id: be.id, email: be.email, name: be.name },
    platform: { id: platform.id, name: platform.name },
  };
  fs.writeFileSync(SEED_FILE, JSON.stringify(seed, null, 2));
  return seed;
}

export function readSeed(): E2eSeed {
  return JSON.parse(fs.readFileSync(SEED_FILE, "utf8")) as E2eSeed;
}

/** 테스트 사이에 사용자 설정을 비운다. */
export async function resetPreferences(): Promise<void> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL });
  await pool.query("delete from user_preferences");
  await pool.end();
}

/**
 * 테스트용 티켓: 요청자(req)가 쓰고 서비스로 바로 제출한다(R4, 작업 큐를 거치지 않는다).
 * `recommend`가 있으면 AI 검토가 남기는 대상 추천 비고(ai_note)를 같은 모양으로 남긴다.
 */
export async function seedTicket(input: {
  title: string;
  body?: string;
  target: Target;
  urgency?: Urgency;
  recommend?: { target: Exclude<Target, null>; reason: string };
  /** 정리본을 만든 summarizer 판단 기록도 남긴다(AI 검토 결과 평가 대상이 된다). */
  judged?: boolean;
  /** 정리본 뒤에 summarizer 실패 판단을 남긴다(다시 검토 실패 안내 시험용). */
  failedAfter?: boolean;
}): Promise<{ id: string; number: number; title: string }> {
  const seed = readSeed();
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 2 });
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const d = await createDraft(db, {
      projectId: seed.demoProject.id,
      authorId: seed.req.id,
      title: input.title,
      body: input.body ?? "재현: 화면을 열면 바로 보여요.",
      category: "defect",
      urgency: input.urgency ?? "normal",
    });
    await performAction(db, {
      ticketId: d.id,
      expectedVersion: d.version,
      action: { type: "submit", target: input.target },
      actor: await getActorCtx(db, seed.demoProject.id, seed.req.id),
    });
    // 인터뷰에 답한 티켓만 AI 검토 결과(정리본)가 있다. 작업 큐를 거치지 않았으므로 답변 기록과 정리본을 바로 둔다
    // (정리본이 없으면 상세 화면이 정리본을 기다리며 1.5초마다 새로 고친다).
    await seedAnsweredInterview(db, d.id);
    await db.insert(ticketSummaries).values({
      ticketId: d.id,
      markdown: `## 증상\n${input.title}`,
      data: { fillRate: 0.4 },
      generatedFrom: "interview",
      // 앱 코드와 같은 시계(JS)로 찍는다: E2E 데이터베이스의 시간대가 UTC가 아니면 DB 기본값(now())은 어긋난다.
      createdAt: new Date(),
    });
    if (input.judged) {
      const profile = await getActiveProfile(db, seed.demoProject.id, "summarizer");
      await db.insert(aiJudgments).values({
        ticketId: d.id,
        projectId: seed.demoProject.id,
        role: "summarizer",
        profileVersionId: profile.versionId,
        input: {},
        output: {},
        evidence: [],
        steps: [],
        status: "ok",
      });
    }
    if (input.failedAfter) {
      const profile = await getActiveProfile(db, seed.demoProject.id, "summarizer");
      await db.insert(aiJudgments).values({
        ticketId: d.id,
        projectId: seed.demoProject.id,
        role: "summarizer",
        profileVersionId: profile.versionId,
        input: {},
        output: {},
        evidence: [],
        steps: [],
        status: "failed",
        error: "AI 응답 시간이 초과됐어요.",
        createdAt: new Date(Date.now() + 1000),
      });
    }
    if (input.recommend) {
      await db.insert(ticketEvents).values({
        ticketId: d.id,
        actorId: null,
        actorKind: "ai",
        type: "ai_note",
        to: { note: "target_recommendation", target: input.recommend.target, reason: input.recommend.reason, evidence: [] },
        reason: "AI가 추천한 대상이에요. 대상은 바뀌지 않았어요.",
      });
    }
    return { id: d.id, number: d.number, title: d.title };
  } finally {
    await pool.end();
  }
}

/**
 * 시연 시드(`pnpm seed:demo`와 같은 seedDemo)를 E2E 데이터베이스에 얹는다. 데모 흐름 스펙(e2e/demo-flow.spec.ts)이 쓴다.
 * 샘플 레포 분석 작업(repo.analyze)은 앱 서버의 크론 경로로 돌린다(가짜 AI 규칙은 서버 안에서 실행된다).
 */
export async function seedSampleDemo(): Promise<{ projectId: string }> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 4 });
  const db = drizzle(pool, { schema }) as unknown as Db;
  try {
    const handoverMarkdown = fs.readFileSync(path.resolve(__dirname, "../../docs/demo/workwrap-handover.md"), "utf8");
    const { projectId } = await seedDemo(db, createAuth(db), { handoverMarkdown });
    return { projectId };
  } finally {
    await pool.end();
  }
}

/** 시연 시드 프로젝트의 id. */
export async function sampleProjectId(): Promise<string> {
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    const { rows } = await pool.query("select id from projects where name = $1 and repo_url = $2", [DEMO_PROJECT_NAME, DEMO_REPO_URL]);
    if (!rows[0]) throw new Error("시연 시드 프로젝트가 없어요");
    return rows[0].id as string;
  } finally {
    await pool.end();
  }
}

/** 대기 중인 작업(샘플 레포 분석)을 앱 서버의 크론 경로로 다 돌린다. */
export async function runJobsViaServer(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`http://localhost:${E2E_PORT}/api/cron/jobs`, { headers: { authorization: `Bearer ${e2eEnv.CRON_SECRET}` } });
    if (!res.ok) throw new Error(`cron 호출에 실패했어요: ${res.status}`);
    const { processed } = (await res.json()) as { processed: number };
    if (processed === 0) break;
  }
  // 조용히 포기하지 않는다: 근거용 커밋이 든 성공 스냅샷이 없으면 해소 카드 근거가 사라져 스펙이 엉뚱하게 실패한다.
  const projectId = await sampleProjectId();
  const pool = new Pool({ connectionString: E2E_DATABASE_URL, max: 1 });
  try {
    const { rows } = await pool.query("select status, error from repo_snapshots where project_id = $1 order by created_at desc limit 1", [projectId]);
    if (rows[0]?.status !== "ok") {
      throw new Error(`E2E 준비 실패: 시연 프로젝트의 레포 분석 스냅샷이 성공 상태가 아니에요(${rows[0]?.status ?? "없음"}${rows[0]?.error ? `: ${rows[0].error}` : ""}).`);
    }
  } finally {
    await pool.end();
  }
}
