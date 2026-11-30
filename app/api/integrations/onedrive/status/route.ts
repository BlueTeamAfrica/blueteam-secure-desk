import { NextRequest, NextResponse } from "next/server";
import { requireFirebaseUser } from "@/app/_lib/server/userApiAuth";
import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
import { getOneDriveTokenSet } from "@/app/_lib/server/onedriveTokenStore";
import { getPersonalOneDriveToken } from "@/app/_lib/server/personalOneDriveTokenStore";
import { getValidWorkspaceAccessToken } from "@/app/_lib/server/workspaceOneDriveToken";
import { fetchMicrosoftIdentity, type MicrosoftAccountIdentity } from "@/app/_lib/server/microsoftProfile";

export const runtime = "nodejs";

type AccountOut = { name?: string; email?: string } | null;

function accountOut(id: MicrosoftAccountIdentity | null | undefined): AccountOut {
  if (!id || (!id.name && !id.email)) return null;
  return { ...(id.name ? { name: id.name } : {}), ...(id.email ? { email: id.email } : {}) };
}

/**
 * GET /api/integrations/onedrive/status
 *
 * Owner/admin only. Returns:
 * - `connected` + `account`: the WORKSPACE connection (settings/integrations.oneDrive), which all
 *   background sync uses (new-case upload, stage moves, DOCX refresh).
 * - `personal`: the caller's own connection (integrations/onedrive/users/{uid}), used only by the
 *   case page's manual "Export to OneDrive".
 * Account = Microsoft display name + email. Stored at connect time; for connections made before
 * that was stored, it is read live from Graph /me with the existing token. Tokens are never returned.
 */
export async function GET(request: NextRequest) {
  const auth = await requireFirebaseUser(request);
  if (!auth.ok) return auth.response;
  const { user } = auth;

  const role = await fetchWorkspaceRole(user.uid);
  if (role !== "owner" && role !== "admin") {
    return NextResponse.json({ connected: false, account: null, personal: { connected: false, account: null } }, { status: 200 });
  }

  let connected = false;
  let account: AccountOut = null;
  let configError: string | undefined;
  try {
    const token = await getOneDriveTokenSet();
    if (token) {
      const expiresAt = new Date(token.expires_at).getTime();
      connected = !!token.refresh_token || (!Number.isNaN(expiresAt) && expiresAt > Date.now());
      account = accountOut({ name: token.account_name, email: token.account_email });
      if (connected && !account) {
        const access = await getValidWorkspaceAccessToken();
        if (access) account = accountOut(await fetchMicrosoftIdentity(access));
      }
    }
  } catch (e) {
    // Most likely: INTEGRATIONS_TOKEN_SECRET is not set on this environment.
    console.error("[OneDrive status]", e instanceof Error ? e.message : String(e));
    configError = "Token storage is misconfigured. Check server environment.";
  }

  let personal: { connected: boolean; account: AccountOut } = { connected: false, account: null };
  try {
    const p = await getPersonalOneDriveToken(user.uid);
    if (p) {
      const expiresAt = new Date(p.expiresAt).getTime();
      const live = !Number.isNaN(expiresAt) && expiresAt > Date.now() + 30_000;
      let pAccount = accountOut({ name: p.accountName, email: p.accountEmail });
      if (!pAccount && live) pAccount = accountOut(await fetchMicrosoftIdentity(p.accessToken));
      personal = { connected: !!p.refreshToken || live, account: pAccount };
    }
  } catch {
    /* personal status is informational only */
  }

  return NextResponse.json(
    { connected, account, personal, ...(configError ? { configError } : {}) },
    { status: 200 },
  );
}
