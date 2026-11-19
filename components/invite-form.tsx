"use client";

import { useActionState } from "react";
import { createInvite, type InviteState } from "@/lib/invitations";

export function InviteForm({ slug }: { slug: string }) {
  const [state, action, pending] = useActionState<InviteState, FormData>(
    createInvite.bind(null, slug),
    null,
  );

  return (
    <form action={action} className="space-y-3">
      <input
        name="email"
        type="email"
        required
        placeholder="Email"
        className="w-full rounded-md border px-3 py-2"
      />
      <select name="role" className="w-full rounded-md border px-3 py-2">
        <option value="KITCHEN">Kitchen</option>
        <option value="WAITER">Waiter</option>
      </select>
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-black px-4 py-2 text-white disabled:opacity-50"
      >
        {pending ? "Creating…" : "Create invite link"}
      </button>

      {state?.ok === false && <p className="text-red-600">{state.error}</p>}

      {state?.ok && (
        <div className="space-y-2 rounded-md border p-3">
          <p className="text-sm">
            Invite for <strong>{state.email}</strong>. Copy the link now; it won&#39;t be shown again.
          </p>
          <input
            readOnly
            value={state.link}
            onFocus={(e) => e.currentTarget.select()}
            className="w-full rounded-md border px-2 py-1 text-sm"
          />
          <button
            type="button"
            className="rounded-md border px-3 py-1 text-sm"
            onClick={() => navigator.clipboard.writeText(state.link)}
          >
            Copy link
          </button>
        </div>
      )}
    </form>
  );
}