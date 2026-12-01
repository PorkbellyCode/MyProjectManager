"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth-client";
import { AuthFrame } from "@/components/app-shell/auth-frame";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export function SignupForm({ description }: { description: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setPending(true);
    const f = new FormData(e.currentTarget);
    const { error } = await authClient.signUp.email({
      name: String(f.get("name")).trim(),
      email: String(f.get("email")).trim(),
      password: String(f.get("password")),
    });
    setPending(false);
    if (error) return setError("가입하지 못했어요. 이미 가입한 이메일이면 로그인해 주세요.");
    router.push("/");
    router.refresh();
  }

  return (
    <AuthFrame title="가입" description={description}>
      <form onSubmit={onSubmit} className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <Label htmlFor="name">이름</Label>
          <Input id="name" name="name" required maxLength={50} autoComplete="name" />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="email">이메일</Label>
          <Input id="email" name="email" type="email" required autoComplete="email" />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="password">비밀번호</Label>
          <Input id="password" name="password" type="password" required minLength={8} autoComplete="new-password" aria-describedby="password-hint" />
          <p id="password-hint" className="text-[13px] text-muted-text">
            8자 이상
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={pending} className="w-full">
          가입하기
        </Button>
        <p className="text-center text-sm text-muted-text">
          이미 계정이 있나요?{" "}
          <Link href="/login" className="font-medium text-text underline underline-offset-2">
            로그인
          </Link>
        </p>
      </form>
    </AuthFrame>
  );
}
