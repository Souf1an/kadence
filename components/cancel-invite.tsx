"use client";

import { useActionState } from "react";
import { useTranslations } from "next-intl";
import { revokeInvite, type RevokeInviteState } from "@/lib/invitations";
import { isolate } from "@/lib/bidi";
import { ConfirmDialog } from "@/components/confirm-dialog";

// "Cancel invitation" on the Team page: the same pop-up as Remove, with its own short message.
export function CancelInvite({ slug, invitationId, email }: { slug: string; invitationId: string; email: string }) {
  const t = useTranslations("Team");
  const tErr = useTranslations("Errors");
  const [state, action, pending] = useActionState<RevokeInviteState, FormData>(revokeInvite.bind(null, slug, invitationId), null);

  return (
    <ConfirmDialog
      openLabel={t("revoke")}
      title={t("revokeTitle")}
      message={t("revokeConfirm", { email: isolate(email) })}
      cancelLabel={t("revokeKeep")}
      confirmLabel={t("revoke")}
      workingLabel={t("revoking")}
      action={action}
      pending={pending}
      error={state?.ok === false ? tErr(state.error as "SERVER_ERROR") : null}
      done={state?.ok === true}
    />
  );
}
