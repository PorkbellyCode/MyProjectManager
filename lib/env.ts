import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

// 환경 변수는 이 파일로만 읽는다. 필수 값이 없으면 import 시점에 실패한다.
export const env = createEnv({
  server: {
    DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(1),
    BETTER_AUTH_URL: z.string().url(),
    // OIDC 연결(Vercel)은 BLOB_STORE_ID를, 그 외(로컬 등)는 읽기/쓰기 토큰을 쓴다.
    BLOB_STORE_ID: z.string().min(1).optional(),
    BLOB_READ_WRITE_TOKEN: z.string().min(1).optional(),
    APP_ENCRYPTION_KEY: z.string().min(1),
    CRON_SECRET: z.string().min(1),
    LANGFUSE_PUBLIC_KEY: z.string().min(1).optional(),
    LANGFUSE_SECRET_KEY: z.string().min(1).optional(),
    LANGFUSE_BASEURL: z.string().url().optional(),
    // 검색 서비스(services/search). 둘 중 하나라도 없으면 형태소·임베딩 없이 DB 검색만 한다.
    SEARCH_SERVICE_URL: z.string().url().optional(),
    SEARCH_SERVICE_TOKEN: z.string().min(1).optional(),
    MPM_FAKE_AI: z.literal("1").optional(),
    MPM_FAKE_BLOB: z.literal("1").optional(),
  },
  client: {},
  experimental__runtimeEnv: {},
  emptyStringAsUndefined: true,
  onValidationError: (issues) => {
    const detail = issues.map((i) => `${i.path?.join(".") ?? "?"}: ${i.message}`).join(", ");
    throw new Error(`환경 변수가 올바르지 않아요: ${detail}`);
  },
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
});
