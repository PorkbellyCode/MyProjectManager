-- 대상 사람을 담당자로 합친다(담당자가 비어 있을 때만).
UPDATE "tickets" SET "assignee_id" = "target_user_id"
  WHERE "target_user_id" IS NOT NULL AND "assignee_id" IS NULL;
--> statement-breakpoint
-- 담당자의 소속 그룹이 이 프로젝트에 하나뿐이면 담당 그룹도 채운다.
UPDATE "tickets" t SET "target_group_id" = (
    SELECT gm."group_id" FROM "group_members" gm JOIN "groups" g ON g."id" = gm."group_id"
    WHERE gm."user_id" = t."assignee_id" AND g."project_id" = t."project_id")
  WHERE t."target_group_id" IS NULL AND t."target_user_id" IS NOT NULL AND t."assignee_id" = t."target_user_id"
    AND (SELECT count(*) FROM "group_members" gm JOIN "groups" g ON g."id" = gm."group_id"
         WHERE gm."user_id" = t."assignee_id" AND g."project_id" = t."project_id") = 1;
--> statement-breakpoint
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_target_user_id_user_id_fk";
--> statement-breakpoint
ALTER TABLE "tickets" DROP COLUMN "target_user_id";
