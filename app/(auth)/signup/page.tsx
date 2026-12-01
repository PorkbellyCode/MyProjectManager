import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { AuthFrameSkeleton } from "@/components/app-shell/auth-frame";
import { SignupForm } from "./signup-form";

export const metadata = { title: "가입" };

const DESCRIPTION = "가입하면 새 프로젝트를 만들거나, 받은 초대 링크로 프로젝트에 들어갈 수 있어요.";

/** 공개 가입(형준 결정 2026-12-01). 이미 로그인했으면 앱으로 보낸다. */
export default function SignupPage() {
  return (
    <Suspense fallback={<AuthFrameSkeleton title="가입" description={DESCRIPTION} />}>
      <SignedInRedirect />
    </Suspense>
  );
}

async function SignedInRedirect() {
  if (await getSessionUser()) redirect("/");
  return <SignupForm description={DESCRIPTION} />;
}
