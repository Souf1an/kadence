"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { signOut } from "@/lib/auth-client";

// `ghost` (owner sidebar and More sheet): an underlined action with an exit icon, as in the warm mockup.
export function SignOutButton({ variant = "secondary" }: { variant?: "secondary" | "ghost" }) {
  const t = useTranslations("Kitchen");
  const router = useRouter();
  return (
    <button
      className={variant === "ghost" ? "btn btn-ghost btn-sm" : "btn btn-secondary btn-sm"}
      onClick={async () => {
        await signOut();
        router.push("/sign-in");
      }}
    >
      {variant === "ghost" && (
        <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0 rtl:-scale-x-100" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          <path d="M10 5H5v14h5" />
          <path d="M14 8l4 4-4 4" />
          <path d="M18 12H9" />
        </svg>
      )}
      {t("signOut")}
    </button>
  );
}
