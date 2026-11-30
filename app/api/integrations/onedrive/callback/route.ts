import { NextRequest, NextResponse } from "next/server";
import { exchangeAuthCode } from "@/app/_lib/server/microsoftDelegatedOAuth";
import { consumeAuthState, setPersonalOneDriveToken } from "@/app/_lib/server/personalOneDriveTokenStore";
import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
import { setOneDriveTokenSet } from "@/app/_lib/server/onedriveTokenStore";
import { fetchMicrosoftIdentity } from "@/app/_lib/server/microsoftProfile";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const errorDescription = url.searchParams.get("error_description");

  if (error) {
    const msg = errorDescription || "OneDrive connection was cancelled.";
    return NextResponse.redirect(new URL(`/settings?onedrive=error&msg=${encodeURIComponent(msg)}`, url));
  }
  if (!code || !state) {
    return NextResponse.redirect(new URL("/settings?onedrive=error&msg=Missing%20OAuth%20code", url));
  }

  try {
    const pending = await consumeAuthState(state);
    if (!pending) {
      return NextResponse.redirect(new URL("/settings?onedrive=error&msg=Invalid%20OAuth%20state", url));
    }

    const token = await exchangeAuthCode({ code, codeVerifier: pending.codeVerifier });
    const expiresAt = new Date(Date.now() + Math.max(30, token.expiresIn ?? 3600) * 1000).toISOString();

    // Account identity for display in Settings (name + email). Raw tokens never reach the client.
    const identity = await fetchMicrosoftIdentity(token.accessToken);
    const connectedAt = new Date().toISOString();
    await setPersonalOneDriveToken(pending.uid, {
      accessToken: token.accessToken,
      refreshToken: token.refreshToken,
      expiresAt,
      connectedAt,
      accountEmail: identity.email,
      accountName: identity.name,
      providerUserId: identity.id,
    });

    // For owners and admins, promote this connection to the workspace-level token store.
    // This allows background sync operations (auto-upload, stage moves, pull-sync) to use
    // the connected account without requiring a per-request user session.
    // IMPORTANT: if this fails (e.g. INTEGRATIONS_TOKEN_SECRET not set in env), we must
    // redirect to an error — not silently succeed — because the sync will be broken.
    const role = await fetchWorkspaceRole(pending.uid);
    if (role === "owner" || role === "admin") {
      await setOneDriveTokenSet({
        access_token: token.accessToken,
        refresh_token: token.refreshToken,
        expires_at: expiresAt,
        expires_in: token.expiresIn,
        scope: token.scope,
        token_type: token.tokenType,
        account_email: identity.email,
        account_name: identity.name,
        provider_user_id: identity.id,
        connected_at: connectedAt,
        connected_by_uid: pending.uid,
      });
    }

    return NextResponse.redirect(new URL("/settings?onedrive=connected", url));
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not connect OneDrive.";
    return NextResponse.redirect(new URL(`/settings?onedrive=error&msg=${encodeURIComponent(msg)}`, url));
  }
}

