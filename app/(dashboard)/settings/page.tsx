"use client";

import { useAuth } from "@/app/_components/auth/AuthContext";
import { mayAccessSettingsInUi } from "@/app/_lib/rbac";
import { getFirebaseAuth } from "@/app/_lib/firebase/auth";
import {
  fetchOneDriveStatus,
  formatOneDriveAccount,
  startOneDriveConnect,
  type OneDriveStatus,
} from "@/app/_lib/integrations/onedrive/client";
import { fillTemplate } from "@/app/_lib/i18n/format";
import { useEffect, useMemo, useState } from "react";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";

export default function SettingsPage() {
  const { state } = useAuth();
  const sessionReady = state.status === "signedInWorkspace";
  const role = sessionReady ? state.role : null;
  const canSeeIntegrations = role === "owner" || role === "admin";
  const { labels } = useDashboardBranding();
  const sl = labels.settingsLabels;

  const [oneDriveConnected, setOneDriveConnected] = useState<boolean | null>(null);
  const [oneDriveStatus, setOneDriveStatus] = useState<OneDriveStatus | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [oneDriveBusy, setOneDriveBusy] = useState(false);
  const [oneDriveError, setOneDriveError] = useState<string | null>(null);

  const [diagBusy, setDiagBusy] = useState(false);
  const [diagResult, setDiagResult] = useState<Record<string, unknown> | null>(null);

  const idTokenFn = useMemo(() => {
    return async () => {
      const user = getFirebaseAuth().currentUser;
      if (!user) throw new Error("Not signed in");
      return await user.getIdToken(true);
    };
  }, []);

  function startConnect() {
    setOneDriveError(null);
    setOneDriveBusy(true);
    (async () => {
      try {
        const result = await startOneDriveConnect({ getIdToken: idTokenFn });
        if (!result.ok) {
          setOneDriveError(result.error);
          return;
        }
        window.location.assign(result.url);
      } catch {
        setOneDriveError("Could not start OneDrive connection.");
      } finally {
        setOneDriveBusy(false);
      }
    })();
  }

  useEffect(() => {
    if (!sessionReady || !canSeeIntegrations) {
      setOneDriveConnected(null);
      return;
    }
    let cancelled = false;
    (async () => {
      const user = getFirebaseAuth().currentUser;
      if (!user) return;
      const result = await fetchOneDriveStatus({ getIdToken: () => user.getIdToken(true) });
      if (cancelled) return;
      if (!result.ok) {
        setOneDriveConnected(false);
        setOneDriveStatus(null);
        return;
      }
      setOneDriveConnected(result.connected);
      setOneDriveStatus(result);
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionReady, canSeeIntegrations]);

  if (state.status === "signedInWorkspace" && !mayAccessSettingsInUi(state.role)) {
    return (
      <div className="stack-20">
        <div className="auth-card" style={{ maxWidth: 520, margin: "0 auto" }}>
          <h1 className="heading-xl">{sl?.unavailableTitle ?? "Settings unavailable"}</h1>
          <p className="subtext">
            {sl?.unavailableBody ?? "Your workspace role does not include access to settings. Ask an owner or admin if you need a change."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="stack-20">
      <div>
        <h1 className="page-intro-title">{sl?.pageTitle ?? "Settings"}</h1>
        <p className="page-intro-desc">
          {sl?.pageDesc ?? "Workspace preferences and how your organisation handles sensitive information."}
        </p>
      </div>

      <section className="card stack-16">
        <div className="header-title">{sl?.sectionWorkspaceProfileTitle ?? "Workspace profile"}</div>
        <p className="subtext" style={{ margin: 0 }}>
          {sl?.sectionWorkspaceProfileBody ?? "Your workspace name and region will appear here once configured for your organisation."}
        </p>
      </section>

      <section className="card stack-16">
        <div className="header-title">{sl?.sectionSecurityTitle ?? "Security"}</div>
        <p className="subtext" style={{ margin: 0 }}>
{sl?.sectionSecurityBody ?? "Sign-in policies and session reminders are managed by your organisation's IT lead."}
        </p>
      </section>

      <section className="card stack-16">
        <div className="header-title">{sl?.sectionDataHandlingTitle ?? "Data handling"}</div>
        <p className="subtext" style={{ margin: 0 }}>
          {sl?.sectionDataHandlingBody ?? "Retention and export rules for cases and reporter messages are agreed with your leadership team and applied at the infrastructure level."}
        </p>
      </section>

      <section className="card stack-16">
        <div className="header-title">{sl?.sectionIntegrationsTitle ?? "Integrations"}</div>
        <p className="subtext" style={{ margin: 0 }}>
          {sl?.sectionIntegrationsBody ?? "Connect your newsroom tools to streamline exports."}
        </p>
        {canSeeIntegrations ? (
          <div className="stack-12" style={{ marginTop: 10 }}>
            <div className="action-row" style={{ flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn"
                disabled={oneDriveBusy || confirmReplace}
                onClick={() => {
                  setOneDriveError(null);
                  // Connecting as owner/admin replaces the workspace connection: confirm first.
                  if (oneDriveConnected) {
                    setConfirmReplace(true);
                    return;
                  }
                  startConnect();
                }}
              >
                {oneDriveConnected ? (sl?.oneDriveReconnect ?? "Reconnect OneDrive") : (sl?.oneDriveConnect ?? "Connect OneDrive")}
              </button>
              {oneDriveConnected === null ? (
                <div className="small-muted" style={{ alignSelf: "center" }}>
                  {sl?.oneDriveCheckingStatus ?? "Checking status…"}
                </div>
              ) : null}
            </div>
            {oneDriveConnected !== null ? (
              <dl className="stack-8" style={{ margin: 0 }}>
                <div>
                  <dt className="side-label">{sl?.oneDriveWorkspaceLabel ?? "Workspace sync account"}</dt>
                  <dd style={{ margin: 0 }}>
                    {oneDriveConnected ? (
                      <bdi>
                        {formatOneDriveAccount(oneDriveStatus?.account ?? null) ??
                          `${sl?.oneDriveConnected ?? "Connected"} · ${sl?.oneDriveAccountUnknown ?? "account name unavailable"}`}
                      </bdi>
                    ) : (
                      sl?.oneDriveNotConnected ?? "Not connected"
                    )}
                  </dd>
                  <div className="small-muted">
                    {sl?.oneDriveWorkspaceHint ?? "All automatic syncing (new cases, stage moves, DOCX refresh) goes to this account's OneDrive."}
                  </div>
                </div>
                <div>
                  <dt className="side-label">{sl?.oneDrivePersonalLabel ?? "Your export account"}</dt>
                  <dd style={{ margin: 0 }}>
                    {oneDriveStatus?.personal.connected ? (
                      <bdi>
                        {formatOneDriveAccount(oneDriveStatus.personal.account) ??
                          `${sl?.oneDriveConnected ?? "Connected"} · ${sl?.oneDriveAccountUnknown ?? "account name unavailable"}`}
                      </bdi>
                    ) : (
                      sl?.oneDriveNotConnected ?? "Not connected"
                    )}
                  </dd>
                  <div className="small-muted">
                    {sl?.oneDrivePersonalHint ?? "Used only when you press “Export to OneDrive” on a case."}
                  </div>
                </div>
              </dl>
            ) : null}
            {confirmReplace ? (
              <div className="alert alert-danger stack-8" role="alertdialog" aria-labelledby="onedrive-replace-title">
                <div id="onedrive-replace-title" style={{ fontWeight: 600 }}>
                  {sl?.oneDriveReplaceTitle ?? "Replace the OneDrive connection?"}
                </div>
                <div>
                  {fillTemplate(
                    sl?.oneDriveReplaceBody ??
                      "This will replace the connection for {account} — all syncing will go to the new account.",
                    {
                      account:
                        formatOneDriveAccount(oneDriveStatus?.account ?? null) ??
                        (sl?.oneDriveAccountUnknown ?? "account name unavailable"),
                    },
                  )}
                </div>
                <div className="action-row">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={oneDriveBusy}
                    onClick={() => {
                      setConfirmReplace(false);
                      startConnect();
                    }}
                  >
                    {sl?.oneDriveReplaceConfirm ?? "Replace connection"}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setConfirmReplace(false)}>
                    {sl?.oneDriveReplaceCancel ?? "Cancel"}
                  </button>
                </div>
              </div>
            ) : null}
            {oneDriveError ? (
              <div className="alert alert-danger" role="alert">
                {oneDriveError}
              </div>
            ) : null}

            {/* Diagnostic panel — visible to owner/admin whether connected or not */}
            <div className="stack-8" style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <div className="small-muted">
{sl?.oneDriveDiagHint ?? "If sync is not working, run diagnostics to see exactly what is misconfigured."}
              </div>
              <div className="action-row">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={diagBusy}
                  onClick={() => {
                    setDiagResult(null);
                    setDiagBusy(true);
                    (async () => {
                      try {
                        const user = getFirebaseAuth().currentUser;
                        if (!user) throw new Error("Not signed in");
                        const token = await user.getIdToken(true);
                        const res = await fetch("/api/admin/onedrive/test", {
                          headers: { Authorization: `Bearer ${token}` },
                        });
                        const data = await res.json().catch(() => ({ error: "Could not parse response" }));
                        setDiagResult(data as Record<string, unknown>);
                      } catch (e) {
                        setDiagResult({ error: e instanceof Error ? e.message : "Request failed" });
                      } finally {
                        setDiagBusy(false);
                      }
                    })();
                  }}
                >
                  {diagBusy ? (sl?.oneDriveDiagRunning ?? "Running…") : (sl?.oneDriveDiagButton ?? "Diagnose connection")}
                </button>
              </div>
              {diagResult ? (
                <div style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  padding: "12px 14px",
                  fontSize: 12,
                  fontFamily: "var(--font-mono)",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-all",
                  maxHeight: 320,
                  overflowY: "auto",
                }}>
                  {JSON.stringify(diagResult, null, 2)}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="small-muted" style={{ marginTop: 10 }}>
{sl?.oneDriveRestrictedNotice ?? "OneDrive connections are available to workspace owners and admins."}
          </div>
        )}
      </section>

      <section className="card stack-16">
        <div className="header-title">{sl?.sectionTeamAccessTitle ?? "Team access"}</div>
        <p className="subtext" style={{ margin: 0 }}>
          {sl?.sectionTeamAccessBody ?? "Invitations and role changes will be available here once member management is turned on for your workspace."}
        </p>
      </section>
    </div>
  );
}
