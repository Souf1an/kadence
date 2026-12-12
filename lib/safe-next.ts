// Where sign-in may send someone back to (auth slice 2, owner decision Dec 12): ONLY an invitation page,
// "/{en|fr|ar}/invite/{token}" with a 43-character base64url token (32 random bytes, lib/invite-token.ts). Anything
// else (another path, a full URL, "//host", backslashes, encoded characters, a query or a fragment) is refused and
// the caller uses its default ("/kitchen"). Pure, client-safe. scripts/test-auth-pages.ts checks it.
const INVITE_PATH = /^\/(en|fr|ar)\/invite\/[A-Za-z0-9_-]{43}$/;

export function safeNext(value: string | null | undefined): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  return INVITE_PATH.test(value) ? value : null;
}

export function inviteSignInHref(locale: string, token: string): string {
  return `/${locale}/sign-in?next=${encodeURIComponent(`/${locale}/invite/${token}`)}`;
}
