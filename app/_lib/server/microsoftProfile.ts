import "server-only";

export type MicrosoftAccountIdentity = {
  /** Graph displayName. */
  name?: string;
  /** Graph mail, or userPrincipalName when mail is empty. */
  email?: string;
  /** Graph user id. */
  id?: string;
};

/**
 * Reads the signed-in Microsoft account's display name and email from Graph /me.
 * Best-effort: returns an empty object on any failure. Never returns or logs the token.
 */
export async function fetchMicrosoftIdentity(accessToken: string): Promise<MicrosoftAccountIdentity> {
  try {
    const res = await fetch("https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (!res.ok) return {};
    const me = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (!me) return {};
    const email =
      typeof me.mail === "string" && me.mail
        ? me.mail
        : typeof me.userPrincipalName === "string" && me.userPrincipalName
          ? me.userPrincipalName
          : undefined;
    return {
      name: typeof me.displayName === "string" && me.displayName ? me.displayName : undefined,
      email,
      id: typeof me.id === "string" ? me.id : undefined,
    };
  } catch {
    return {};
  }
}
