"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { signOut } from "@/lib/auth-client";

export function SignOutButton() {
  const t = useTranslations("Kitchen");
  const router = useRouter();
  return (
    <button
      className="btn btn-secondary btn-sm"
      onClick={async () => {
        await signOut();
        router.push("/sign-in");
      }}
    >
      {t("signOut")}
    </button>
  );
}