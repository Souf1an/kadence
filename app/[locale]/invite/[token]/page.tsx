import { connection } from "next/server";
import { Suspense } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { findValidInvitation } from "@/lib/invite-token";
import { joinInvite } from "@/lib/accept-invite";
import { AcceptInviteForm } from "@/components/accept-invite-form";

type Params = Promise<{ token: string }>;

const ROLE_LABEL = {
  OWNER: "an owner",
  KITCHEN: "kitchen staff",
  WAITER: "a waiter",
} as const;

export default function InvitePage({ params }: { params: Params }) {
  return (
    <main className="mx-auto max-w-sm p-6">
      <Suspense fallback={<p className="text-gray-500">Loading…</p>}>
        <Invite params={params} />
      </Suspense>
    </main>
  );
}

async function Invite({ params }: { params: Params }) {
  const { token } = await params;
  await connection();
  const invitation = await findValidInvitation(token);

  if (!invitation) {
    return (
      <>
        <h1 className="text-2xl font-bold">Invitation not valid</h1>
        <p className="mt-2 text-gray-600">
          This link has expired, was already used, or was cancelled. Ask the
          restaurant owner for a new one.
        </p>
      </>
    );
  }

  const heading = (
    <>
      <h1 className="text-2xl font-bold">Join {invitation.restaurant.name}</h1>
      <p className="mt-2 text-gray-600">
        You&#39;ve been invited as {ROLE_LABEL[invitation.role]}.
      </p>
    </>
  );

  const existing = await prisma.user.findUnique({
    where: { email: invitation.email },
    select: { id: true },
  });

  if (!existing) {
    return (
      <>
        {heading}
        <AcceptInviteForm token={token} email={invitation.email} />
      </>
    );
  }

  const session = await auth.api.getSession({ headers: await headers() });

  if (session?.user.email.toLowerCase() === invitation.email) {
    return (
      <>
        {heading}
        <form action={joinInvite.bind(null, token)} className="mt-6">
          <button className="w-full rounded-md bg-black px-4 py-2 text-white">
            Join {invitation.restaurant.name}
          </button>
        </form>
      </>
    );
  }

  return (
    <>
      {heading}
      <p className="mt-4">
        An account for {invitation.email} already exists. Sign in with it, then
        open this link again.
      </p>
      <Link href="/sign-in" className="mt-3 inline-block underline">
        Go to sign-in
      </Link>
    </>
  );
}