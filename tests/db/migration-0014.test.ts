import { afterAll, beforeAll, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * 0014: target_user_id → assignee_id(비어 있을 때), 그 사람의 소속 그룹이 이 프로젝트에 하나면 담당 그룹도 채운다.
 * 0013까지 적용한 DB에 옛 행을 넣고 0014를 적용해 확인한다.
 */
const SRC = path.resolve(__dirname, "../../drizzle");
let client: PGlite;
let rows: Record<string, { assignee_id: string | null; target_group_id: string | null }>;

beforeAll(async () => {
  client = new PGlite({ extensions: { vector, pg_trgm } });
  const pg = drizzle(client);
  const upTo13 = mkdtempSync(path.join(tmpdir(), "mig13-"));
  cpSync(SRC, upTo13, { recursive: true });
  const journalPath = path.join(upTo13, "meta/_journal.json");
  const journal = JSON.parse(readFileSync(journalPath, "utf8"));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 13);
  writeFileSync(journalPath, JSON.stringify(journal));
  await migrate(pg, { migrationsFolder: upTo13 });

  await client.exec(`
    insert into "user"(id, name, email) values ('solo','한그룹','s@x'),('multi','두그룹','m@x'),('none','무소속','n@x'),('other','다른사람','o@x');
    insert into organization(id, name, slug, created_at) values ('org','o','o', now());
    insert into projects(id, organization_id, name, repo_url) values ('00000000-0000-0000-0000-0000000000a1','org','p','r');
    insert into groups(id, project_id, name) values
      ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000a1', 'g1'),
      ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000a1', 'g2');
    insert into group_members(group_id, user_id) values
      ('00000000-0000-0000-0000-0000000000b1','solo'),
      ('00000000-0000-0000-0000-0000000000b1','multi'),
      ('00000000-0000-0000-0000-0000000000b2','multi');
    insert into tickets(id, project_id, number, author_id, title, category, status, target_user_id, target_group_id, assignee_id) values
      ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1',1,'other','solo','defect','assigned','solo',null,null),
      ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000a1',2,'other','multi','defect','assigned','multi',null,null),
      ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000a1',3,'other','none','defect','assigned','none',null,null),
      ('00000000-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000a1',4,'other','taken','defect','in_progress','solo',null,'other'),
      ('00000000-0000-0000-0000-000000000005','00000000-0000-0000-0000-0000000000a1',5,'other','group','defect','queued',null,'00000000-0000-0000-0000-0000000000b2',null);
  `);

  await migrate(pg, { migrationsFolder: SRC });
  const res = await client.query<{ title: string; assignee_id: string | null; target_group_id: string | null }>(
    "select title, assignee_id, target_group_id from tickets",
  );
  rows = Object.fromEntries(res.rows.map((r) => [r.title, r]));
});
afterAll(async () => client.close());

const G1 = "00000000-0000-0000-0000-0000000000b1";
const G2 = "00000000-0000-0000-0000-0000000000b2";

test("대상 사람이 담당자가 되고, 소속 그룹이 하나면 그룹도 채운다", () =>
  expect(rows.solo).toMatchObject({ assignee_id: "solo", target_group_id: G1 }));
test("소속 그룹이 여럿이면 그룹은 비운다", () => expect(rows.multi).toMatchObject({ assignee_id: "multi", target_group_id: null }));
test("소속 그룹이 없으면 그룹은 비운다", () => expect(rows.none).toMatchObject({ assignee_id: "none", target_group_id: null }));
test("이미 담당자가 있으면 그대로 둔다", () => expect(rows.taken).toMatchObject({ assignee_id: "other", target_group_id: null }));
test("그룹 대상 티켓은 그대로", () => expect(rows.group).toMatchObject({ assignee_id: null, target_group_id: G2 }));
test("target_user_id 열은 없다", async () => {
  const r = await client.query("select column_name from information_schema.columns where table_name='tickets' and column_name='target_user_id'");
  expect(r.rows).toHaveLength(0);
});
