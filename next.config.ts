import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // 리드 전용 화면에서 forbidden()(403 화면)을 쓴다.
  experimental: { authInterrupts: true },
  // 그룹 화면은 "멤버와 그룹"으로 합쳐졌다. 예전 링크·북마크는 그룹 묶음으로 보낸다.
  async redirects() {
    return [{ source: "/p/:projectId/admin/groups", destination: "/p/:projectId/admin/members#groups", permanent: true }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
