"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { signOut } from "@/lib/auth-client";
import { Stamp } from "@/components/auth/auth-icons";

// "Sign out and continue" on the invitation page (auth slice 3): Better Auth's sign-out (POST /api/auth/sign-out,
// already allowed by test-authz-matrix), then the same page again, which now shows the signed-out state. A client
// button, not a server-action form: the invitation page of someone signed in with ANOTHER account renders no action
// (scripts/test-invitations.ts).
export function SignOutContinue({ label }: { label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="a-btn a-btn-primary"
      aria-disabled={busy || undefined}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        await signOut();
        router.refresh();
      }}
    >
      <span>{label}</span>
      <Stamp busy={busy} />
    </button>
  );
}
