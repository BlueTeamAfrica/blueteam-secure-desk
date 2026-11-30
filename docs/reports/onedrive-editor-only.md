# OneDrive: editor-only, test traces removed (branch `fix/onedrive-editor-only`, 2026-11-30)

There were no production reads or writes, and no secrets were read or printed. The branch was cut from `origin/main` (9750db2).

## What changed

### 1. Root folder: one place only
- `factsd.ts` now has `integrations.oneDrive.rootFolderName: "dashboard test"`, which replaces `"SecureDesk-Test"`.
- Every OneDrive path is now built by a new helper, `app/_lib/integrations/oneDrivePaths.ts`:
  - `oneDriveRootPath`, `oneDriveStageFolderPath`, `oneDriveManualExportFolderPath`, `oneDriveAllStageFolderPaths`, `encodeOneDrivePath` and `oneDrivePathSegment`.
- Its callers are the background sync, the manual export, the legacy upload route and Diagnose. No other code holds a root or stage name.
- `getExportDestinationForStage` (the UI adapter) still reads the same config fields.

### 2. Stage subfolders, now in Arabic
- `stageFolderMap` is now:
  - incoming → التقديم
  - raw → مواد خام
  - first_edit → تحرير أول
  - second_edit → تحرير ثاني
  - in_review → تصحيح
  - reviewed → مصحح
  - designed → مصمم
- These match the board labels in `app/_lib/i18n/ar.ts:540-546`.
- **Numbering prefix:** superseded by the "Update" section below.

**Encoding bug found and fixed.** All OneDrive names went through `safeExportName`, which keeps only `[a-zA-Z0-9 .,_-()[]{}]` after NFKD.
- Every Arabic stage name would have collapsed to the same folder, `export`.
- Arabic case titles and attachment names were also being reduced to `export`, or to just their ASCII characters.
- The new `oneDrivePathSegment`:
  - normalises to NFC, so أ stays U+0623 and isn't split into ا + hamza;
  - removes only the characters OneDrive rejects (`\ / : * ? " < > | #` and control characters);
  - trims leading and trailing dots and spaces;
  - cuts by code point, not by UTF-16 unit.
- Graph URLs encode each path segment separately (`encodeOneDrivePath`, which is shared with `workspaceOneDriveGraph.encodeDrivePath`). Folder creation sends the raw Unicode name in the JSON body.
- `safeExportName` itself is unchanged. It is still used for the export-package preview names.

### 3. Manual "Export to OneDrive"
- The destination is now `<root>/<manualExportFolderName>`, which is `dashboard test/Exports`, in the **exporting editor's own** OneDrive. It still uses the personal token.
- The new config field `manualExportFolderName: "Exports"` sits next to the root, in the same block.
- Graph's path PUT creates missing parent folders. The DOCX filename also goes through `oneDrivePathSegment`.
- Nothing breaks. The workspace sync uses only the stage folders, so `Exports` doesn't collide with them.

### 4. Test traces removed
- `MOCK_OWNER_OPTIONS` (including "person-mohamed") was deleted from `caseWorkspaceModel.ts`. Nothing referenced it.
- The `factsd.ts` comment "TEST: using SecureDesk-Test in Mohamed's personal OneDrive" is gone.
- The code-comment example paths `SecureDesk-Test/raw` are gone.
- Diagnose now shows the real configured paths (`oneDriveRootFolder`, `manualExportFolder` and each stage path), built by the same helper the sync uses.
- The `ONEDRIVE_AUDIT.md` stage table and root line now describe the new config.
- The `MASTER_HANDOVER.md` export line no longer says SecureDesk-Test or your personal OneDrive.
- `scripts/seed-workspace-owner.mjs` had your Gmail address as its default argument (running it with no argument would seed you as owner). It is now removed: the script requires `<email>` and exits otherwise.
- **Left in place:** the `ar.ts` header comments crediting you as the reviewer of the Arabic strings (lines 7 and 182). They are attribution, not test setup, and are not shown in the UI. Also left: the handover and STATUS mentions of you as the project owner.

### 5. Settings: account display and a replace confirmation
- Connecting now records the Microsoft identity, read from Graph `/me` (`displayName`, plus `mail` or `userPrincipalName`) by `app/_lib/server/microsoftProfile.ts`:
  - **workspace connection:** in the encrypted `settings/integrations.oneDrive` blob, as `account_name`, `account_email`, `provider_user_id`, `connected_at` and `connected_by_uid`;
  - **personal connection:** in the encrypted `integrations/onedrive/users/{uid}` blob, as `accountName`, `accountEmail` and `providerUserId`.
- Token refreshes keep the identity (`withWorkspaceAccountIdentity`, used by `workspaceOneDriveToken` and the legacy upload route). The personal refresh already spread the stored record.
- `GET /api/integrations/onedrive/status` (owner/admin only) now returns `{ connected, account, personal: { connected, account } }`.
  - `account` is `{ name?, email? }`. Tokens are never returned.
  - Connections made before this change have no stored identity. For those, the route reads `/me` live with the existing token.
- The Settings page shows two rows:
  - **"Workspace sync account"**, with a hint that all automatic syncing goes there;
  - **"Your export account"**, with a hint that it is used only for the "Export to OneDrive" button.
  - Each row shows "Name <email>", "Connected · account name unavailable", or "Not connected".
- If a workspace connection exists, Connect or Reconnect first shows a confirmation box that names the current account: "This will replace the connection for X — all syncing will go to the new account." It has "Replace connection" and "Cancel" buttons.
- New strings were added in EN (factsd and demoNgo) and AR (`ar.ts`). Arabic, for your review:
  - حساب المزامنة لمساحة العمل
  - تذهب كل المزامنة التلقائية (المواد الجديدة، نقل المراحل، تحديث ملف DOCX) إلى OneDrive هذا الحساب.
  - حساب التصدير الخاص بك
  - يُستخدم فقط عند الضغط على «تصدير إلى OneDrive» في صفحة المادة.
  - اسم الحساب غير متاح
  - استبدال اتصال OneDrive؟
  - سيؤدي هذا إلى استبدال الاتصال الخاص بـ {account} — وستذهب كل المزامنة إلى الحساب الجديد.
  - استبدال الاتصال
  - إلغاء
- Account names are wrapped in `<bdi>` so that a Latin email shows correctly inside the RTL layout.

### Not changed
- The behaviour that any owner/admin who connects becomes the workspace account is unchanged. The new confirmation makes it visible, but doesn't prevent it.
- Auth gates are unchanged. `requireActiveAdmin` and the role checks are untouched.

## 6. Removing YOUR connections by hand (Firestore console, names only)

First find your uid: Firebase console → Authentication → your user → User UID. `adminUsers/<uid>` uses the same id.

1. **Personal connection.** Delete the whole document `integrations/onedrive/users/<your uid>`.
   - Its fields are `provider`, `encrypted` and `updatedAt`.
   - Delete only that one document. Don't delete `integrations/onedrive` or the `users` subcollection, because other editors' connections live there.
2. **Workspace connection.** In the document `settings/integrations`, delete **only the field `oneDrive`**.
   - It is a map with subfields `provider`, `encrypted` and `updatedAt`.
   - Use the field's ⋮ menu → Delete field. **Don't delete the document.** Other `settings/integrations` fields and the `settings/branding` document must stay.
   - Do this only if the editor hasn't connected yet. Once he connects, this field holds his connection.
3. Optional: leftover `onedriveAuthStates/<random>` docs with field `uid` = your uid. These are short-lived OAuth state, safe to delete, and contain no tokens.
4. Optional: revoke the app from your Microsoft account (account.microsoft.com → Privacy → Apps and services). That invalidates the refresh tokens even if a copy exists somewhere.

If you remove the workspace field before the editor connects, background sync reports "OneDrive is not connected" until he does. Workflow changes still save.

## Checks
- `npm run lint`: exit 0. 0 errors and 2 warnings. Both warnings are in `submissionOneDriveSyncServer.ts` (`buildFileDrivePath` unused, `onedriveFilename` unused). They are the same unused-symbol warnings reported before this change, and their line numbers moved.
- `npx tsc --noEmit`: exit 0.
- `npm run build`: exit 0. All OneDrive routes are dynamic (ƒ) and `/settings` builds.
- Encoding check, run with a copy of `oneDrivePathSegment` and `encodeOneDrivePath`:
```
"dashboard test" → "dashboard test" → dashboard%20test
"التقديم" → "التقديم" → %D8%A7%D9%84%D8%AA%D9%82%D8%AF%D9%8A%D9%85
"مواد خام" → "مواد خام" → %D9%85%D9%88%D8%A7%D8%AF%20%D8%AE%D8%A7%D9%85
"تحرير أول" → "تحرير أول" → %D8%AA%D8%AD%D8%B1%D9%8A%D8%B1%20%D8%A3%D9%88%D9%84
"تحرير ثاني" → "تحرير ثاني" → %D8%AA%D8%AD%D8%B1%D9%8A%D8%B1%20%D8%AB%D8%A7%D9%86%D9%8A
"تصحيح" → "تصحيح" → %D8%AA%D8%B5%D8%AD%D9%8A%D8%AD
"مصحح" → "مصحح" → %D9%85%D8%B5%D8%AD%D8%AD
"مصمم" → "مصمم" → %D9%85%D8%B5%D9%85%D9%85
"Exports" → "Exports" → Exports
"تقرير: نزوح/الفاشر #3?." → "تقرير نزوح الفاشر 3" → %D8%AA%D9%82%D8%B1%D9%8A%D8%B1%20%D9%86%D8%B2%D9%88%D8%AD%20%D8%A7%D9%84%D9%81%D8%A7%D8%B4%D8%B1%203
"أ" → "أ" → %D8%A3
NFD alef+hamza normalised to U+0623: true
dashboard%20test/%D8%AA%D8%AD%D8%B1%D9%8A%D8%B1%20%D8%A3%D9%88%D9%84/Exports
```


## Update: numbered stage folders (2026-11-30, follow-up commit)

Per your instruction, the seven stage folder names in `factsd.ts` `stageFolderMap` now start with a Western digit and a space, in board order:
- `1 التقديم`
- `2 مواد خام`
- `3 تحرير أول`
- `4 تحرير ثاني`
- `5 تصحيح`
- `6 مصحح`
- `7 مصمم`

The comment beside the map says why the prefix is there.

Only `factsd.ts` changed. The names go through the existing `oneDrivePathSegment` / `oneDriveStageFolderPath` helpers, which leave them unchanged.

Not changed:
- **`ONEDRIVE_AUDIT.md`:** its stage table still lists the names without prefixes. I kept it unchanged because you asked for changes only in `factsd.ts`.
- **demoNgo:** unchanged (`01 Intake`…).

Checks:
- `npm run lint`: exit 0, with 0 errors and the same 2 old warnings.
- `npx tsc --noEmit`: exit 0.
- `npm run build`: exit 0.

Encoding and sort check. The prefixed names come out of the sanitiser unchanged, and they sort into board order:
```
"1 التقديم" → unchanged: true → dashboard%20test/1%20%D8%A7%D9%84%D8%AA%D9%82%D8%AF%D9%8A%D9%85
"2 مواد خام" → unchanged: true → dashboard%20test/2%20%D9%85%D9%88%D8%A7%D8%AF%20%D8%AE%D8%A7%D9%85
"3 تحرير أول" → unchanged: true → dashboard%20test/3%20%D8%AA%D8%AD%D8%B1%D9%8A%D8%B1%20%D8%A3%D9%88%D9%84
"4 تحرير ثاني" → unchanged: true → dashboard%20test/4%20%D8%AA%D8%AD%D8%B1%D9%8A%D8%B1%20%D8%AB%D8%A7%D9%86%D9%8A
"5 تصحيح" → unchanged: true → dashboard%20test/5%20%D8%AA%D8%B5%D8%AD%D9%8A%D8%AD
"6 مصحح" → unchanged: true → dashboard%20test/6%20%D9%85%D8%B5%D8%AD%D8%AD
"7 مصمم" → unchanged: true → dashboard%20test/7%20%D9%85%D8%B5%D9%85%D9%85
sorted: 1 التقديم | 2 مواد خام | 3 تحرير أول | 4 تحرير ثاني | 5 تصحيح | 6 مصحح | 7 مصمم
```

Diff:
```diff
diff --git a/app/_lib/org/configs/factsd.ts b/app/_lib/org/configs/factsd.ts
index 6e3cfe9..5f74317 100644
--- a/app/_lib/org/configs/factsd.ts
+++ b/app/_lib/org/configs/factsd.ts
@@ -475,15 +475,15 @@ export const factsdWorkspaceConfig: WorkspaceConfig = {
     oneDrive: {
       enabled: true,
       rootFolderName: "dashboard test",
-      // Same Arabic stage names as the board (app/_lib/i18n/ar.ts). No numeric prefix.
+      // Arabic board stage names (app/_lib/i18n/ar.ts), prefixed "1 "…"7 " so OneDrive sorts them in board order.
       stageFolderMap: {
-        incoming: "التقديم",
-        raw: "مواد خام",
-        first_edit: "تحرير أول",
-        second_edit: "تحرير ثاني",
-        in_review: "تصحيح",
-        reviewed: "مصحح",
-        designed: "مصمم",
+        incoming: "1 التقديم",
+        raw: "2 مواد خام",
+        first_edit: "3 تحرير أول",
+        second_edit: "4 تحرير ثاني",
+        in_review: "5 تصحيح",
+        reviewed: "6 مصحح",
+        designed: "7 مصمم",
       },
       manualExportFolderName: "Exports",
     },
```

## Merge (you run these)
```
git fetch origin
git checkout main
git pull --ff-only origin main
git merge --no-ff origin/fix/onedrive-editor-only
git push origin main
```

## Full diff
```diff
diff --git a/MASTER_HANDOVER.md b/MASTER_HANDOVER.md
index 8069036..a12e639 100644
--- a/MASTER_HANDOVER.md
+++ b/MASTER_HANDOVER.md
@@ -77,7 +77,7 @@
 - Auth: Firebase email/password; `adminUsers/{uid}.active`; role from `/api/me` + `users/{uid}`.
 - Server-only decrypt: `app/api/admin/submissions/[id]/decrypt/route.ts`.
 - Case model centralized: `app/_lib/caseWorkspaceModel.ts`.
-- Export: DOCX manual download (UI export button). OneDrive workspace pipeline is **live and enabled** (`factsd` config `oneDrive.enabled: true`); currently routed to `SecureDesk-Test` in Mohamed's personal OneDrive (test). `exportProvider: "manualDownload"` controls the UI button only, not the background sync. Personal OneDrive export also available per-user.
+- Export: DOCX manual download (UI export button). OneDrive workspace pipeline is **live and enabled** (`factsd` config `oneDrive.enabled: true`); routed to the workspace connection's OneDrive under `integrations.oneDrive.rootFolderName` (factsd.ts) with Arabic stage subfolders; the workspace connection is whichever owner/admin last connected in Settings (shown there by name + email). `exportProvider: "manualDownload"` controls the UI button only, not the background sync. Personal OneDrive export also available per-user.
 - Branded routes: `/dashboard`, `/sudanfacts` (re-exports same shell — no duplicated logic).
 - Editorial manifest generation on `dev`/`build`.
 - Firebase Admin via `FIREBASE_SERVICE_ACCOUNT_BASE64` (Vercel-friendly).
diff --git a/ONEDRIVE_AUDIT.md b/ONEDRIVE_AUDIT.md
index 7f9b25d..ed05524 100644
--- a/ONEDRIVE_AUDIT.md
+++ b/ONEDRIVE_AUDIT.md
@@ -22,16 +22,17 @@ File: `app/_lib/org/configs/factsd.ts`
 
 | CaseStatus key | OneDrive folder name |
 |---|---|
-| `incoming` | `"incoming"` |
-| `raw` | `"raw"` |
-| `first_edit` | `"first edit"` |
-| `second_edit` | `"second edit"` |
-| `in_review` | `"in_review"` |
-| `reviewed` | `"reviewed"` |
-| `designed` | `"designed"` |
-
-Root folder: `"SecureDesk-Test"` (personal test OneDrive — not production)
-Production value (pending): `"Atar Editorial/Editorial - Arabic"`
+| `incoming` | `"التقديم"` |
+| `raw` | `"مواد خام"` |
+| `first_edit` | `"تحرير أول"` |
+| `second_edit` | `"تحرير ثاني"` |
+| `in_review` | `"تصحيح"` |
+| `reviewed` | `"مصحح"` |
+| `designed` | `"مصمم"` |
+
+Root folder: `integrations.oneDrive.rootFolderName` in `app/_lib/org/configs/factsd.ts` (the only place it is set).
+Manual "Export to OneDrive" goes to `<root>/<manualExportFolderName>` (default `Exports`) in the exporting editor's own OneDrive.
+Path helpers: `app/_lib/integrations/oneDrivePaths.ts` (Arabic-safe segment names, per-segment URL encoding).
 
 ---
 
diff --git a/app/(dashboard)/settings/page.tsx b/app/(dashboard)/settings/page.tsx
index 135d3b0..3e37567 100644
--- a/app/(dashboard)/settings/page.tsx
+++ b/app/(dashboard)/settings/page.tsx
@@ -3,7 +3,13 @@
 import { useAuth } from "@/app/_components/auth/AuthContext";
 import { mayAccessSettingsInUi } from "@/app/_lib/rbac";
 import { getFirebaseAuth } from "@/app/_lib/firebase/auth";
-import { fetchOneDriveStatus, startOneDriveConnect } from "@/app/_lib/integrations/onedrive/client";
+import {
+  fetchOneDriveStatus,
+  formatOneDriveAccount,
+  startOneDriveConnect,
+  type OneDriveStatus,
+} from "@/app/_lib/integrations/onedrive/client";
+import { fillTemplate } from "@/app/_lib/i18n/format";
 import { useEffect, useMemo, useState } from "react";
 import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
 
@@ -16,7 +22,8 @@ export default function SettingsPage() {
   const sl = labels.settingsLabels;
 
   const [oneDriveConnected, setOneDriveConnected] = useState<boolean | null>(null);
-  const [oneDriveAccountEmail, setOneDriveAccountEmail] = useState<string | null>(null);
+  const [oneDriveStatus, setOneDriveStatus] = useState<OneDriveStatus | null>(null);
+  const [confirmReplace, setConfirmReplace] = useState(false);
   const [oneDriveBusy, setOneDriveBusy] = useState(false);
   const [oneDriveError, setOneDriveError] = useState<string | null>(null);
 
@@ -31,6 +38,25 @@ export default function SettingsPage() {
     };
   }, []);
 
+  function startConnect() {
+    setOneDriveError(null);
+    setOneDriveBusy(true);
+    (async () => {
+      try {
+        const result = await startOneDriveConnect({ getIdToken: idTokenFn });
+        if (!result.ok) {
+          setOneDriveError(result.error);
+          return;
+        }
+        window.location.assign(result.url);
+      } catch {
+        setOneDriveError("Could not start OneDrive connection.");
+      } finally {
+        setOneDriveBusy(false);
+      }
+    })();
+  }
+
   useEffect(() => {
     if (!sessionReady || !canSeeIntegrations) {
       setOneDriveConnected(null);
@@ -44,11 +70,11 @@ export default function SettingsPage() {
       if (cancelled) return;
       if (!result.ok) {
         setOneDriveConnected(false);
-        setOneDriveAccountEmail(null);
+        setOneDriveStatus(null);
         return;
       }
       setOneDriveConnected(result.connected);
-      setOneDriveAccountEmail(result.accountEmail ?? null);
+      setOneDriveStatus(result);
     })();
     return () => {
       cancelled = true;
@@ -109,36 +135,95 @@ export default function SettingsPage() {
               <button
                 type="button"
                 className="btn"
-                disabled={oneDriveBusy}
+                disabled={oneDriveBusy || confirmReplace}
                 onClick={() => {
                   setOneDriveError(null);
-                  setOneDriveBusy(true);
-                  (async () => {
-                    try {
-                      const result = await startOneDriveConnect({ getIdToken: idTokenFn });
-                      if (!result.ok) {
-                        setOneDriveError(result.error);
-                        return;
-                      }
-                      window.location.assign(result.url);
-                    } catch {
-                      setOneDriveError("Could not start OneDrive connection.");
-                    } finally {
-                      setOneDriveBusy(false);
-                    }
-                  })();
+                  // Connecting as owner/admin replaces the workspace connection: confirm first.
+                  if (oneDriveConnected) {
+                    setConfirmReplace(true);
+                    return;
+                  }
+                  startConnect();
                 }}
               >
                 {oneDriveConnected ? (sl?.oneDriveReconnect ?? "Reconnect OneDrive") : (sl?.oneDriveConnect ?? "Connect OneDrive")}
               </button>
-              <div className="small-muted" style={{ alignSelf: "center" }}>
-                {oneDriveConnected === null
-                  ? (sl?.oneDriveCheckingStatus ?? "Checking status…")
-                  : oneDriveConnected
-                    ? `${sl?.oneDriveConnected ?? "Connected"}${oneDriveAccountEmail ? ` · ${oneDriveAccountEmail}` : ""}`
-                    : (sl?.oneDriveNotConnected ?? "Not connected")}
-              </div>
+              {oneDriveConnected === null ? (
+                <div className="small-muted" style={{ alignSelf: "center" }}>
+                  {sl?.oneDriveCheckingStatus ?? "Checking status…"}
+                </div>
+              ) : null}
             </div>
+            {oneDriveConnected !== null ? (
+              <dl className="stack-8" style={{ margin: 0 }}>
+                <div>
+                  <dt className="side-label">{sl?.oneDriveWorkspaceLabel ?? "Workspace sync account"}</dt>
+                  <dd style={{ margin: 0 }}>
+                    {oneDriveConnected ? (
+                      <bdi>
+                        {formatOneDriveAccount(oneDriveStatus?.account ?? null) ??
+                          `${sl?.oneDriveConnected ?? "Connected"} · ${sl?.oneDriveAccountUnknown ?? "account name unavailable"}`}
+                      </bdi>
+                    ) : (
+                      sl?.oneDriveNotConnected ?? "Not connected"
+                    )}
+                  </dd>
+                  <div className="small-muted">
+                    {sl?.oneDriveWorkspaceHint ?? "All automatic syncing (new cases, stage moves, DOCX refresh) goes to this account's OneDrive."}
+                  </div>
+                </div>
+                <div>
+                  <dt className="side-label">{sl?.oneDrivePersonalLabel ?? "Your export account"}</dt>
+                  <dd style={{ margin: 0 }}>
+                    {oneDriveStatus?.personal.connected ? (
+                      <bdi>
+                        {formatOneDriveAccount(oneDriveStatus.personal.account) ??
+                          `${sl?.oneDriveConnected ?? "Connected"} · ${sl?.oneDriveAccountUnknown ?? "account name unavailable"}`}
+                      </bdi>
+                    ) : (
+                      sl?.oneDriveNotConnected ?? "Not connected"
+                    )}
+                  </dd>
+                  <div className="small-muted">
+                    {sl?.oneDrivePersonalHint ?? "Used only when you press “Export to OneDrive” on a case."}
+                  </div>
+                </div>
+              </dl>
+            ) : null}
+            {confirmReplace ? (
+              <div className="alert alert-danger stack-8" role="alertdialog" aria-labelledby="onedrive-replace-title">
+                <div id="onedrive-replace-title" style={{ fontWeight: 600 }}>
+                  {sl?.oneDriveReplaceTitle ?? "Replace the OneDrive connection?"}
+                </div>
+                <div>
+                  {fillTemplate(
+                    sl?.oneDriveReplaceBody ??
+                      "This will replace the connection for {account} — all syncing will go to the new account.",
+                    {
+                      account:
+                        formatOneDriveAccount(oneDriveStatus?.account ?? null) ??
+                        (sl?.oneDriveAccountUnknown ?? "account name unavailable"),
+                    },
+                  )}
+                </div>
+                <div className="action-row">
+                  <button
+                    type="button"
+                    className="btn btn-primary"
+                    disabled={oneDriveBusy}
+                    onClick={() => {
+                      setConfirmReplace(false);
+                      startConnect();
+                    }}
+                  >
+                    {sl?.oneDriveReplaceConfirm ?? "Replace connection"}
+                  </button>
+                  <button type="button" className="btn btn-ghost" onClick={() => setConfirmReplace(false)}>
+                    {sl?.oneDriveReplaceCancel ?? "Cancel"}
+                  </button>
+                </div>
+              </div>
+            ) : null}
             {oneDriveError ? (
               <div className="alert alert-danger" role="alert">
                 {oneDriveError}
diff --git a/app/_lib/caseWorkspaceModel.ts b/app/_lib/caseWorkspaceModel.ts
index 3b8b101..797bc28 100644
--- a/app/_lib/caseWorkspaceModel.ts
+++ b/app/_lib/caseWorkspaceModel.ts
@@ -557,10 +557,3 @@ export function priorityBadgeClass(p: PriorityLevel): string {
   return "badge badge-route";
 }
 
-export const MOCK_OWNER_OPTIONS: { id: string; name: string; type: "person" | "team" }[] = [
-  { id: "desk-verification", name: "Verification Desk", type: "team" },
-  { id: "desk-editorial", name: "Editorial Desk", type: "team" },
-  { id: "team-security", name: "Security Team", type: "team" },
-  { id: "desk-legal", name: "Legal Desk", type: "team" },
-  { id: "person-mohamed", name: "Mohamed", type: "person" },
-];
diff --git a/app/_lib/i18n/ar.ts b/app/_lib/i18n/ar.ts
index 1509bfb..3730292 100644
--- a/app/_lib/i18n/ar.ts
+++ b/app/_lib/i18n/ar.ts
@@ -295,6 +295,15 @@ const settingsLabels: WorkspaceSettingsLabels = {
   oneDriveDiagRunning: "جارٍ التشغيل…",
   oneDriveDiagButton: "تشخيص الاتصال",
   oneDriveRestrictedNotice: "اتصالات OneDrive متاحة لمالكي مساحة العمل والمديرين فقط.",
+  oneDriveWorkspaceLabel: "حساب المزامنة لمساحة العمل",
+  oneDriveWorkspaceHint: "تذهب كل المزامنة التلقائية (المواد الجديدة، نقل المراحل، تحديث ملف DOCX) إلى OneDrive هذا الحساب.",
+  oneDrivePersonalLabel: "حساب التصدير الخاص بك",
+  oneDrivePersonalHint: "يُستخدم فقط عند الضغط على «تصدير إلى OneDrive» في صفحة المادة.",
+  oneDriveAccountUnknown: "اسم الحساب غير متاح",
+  oneDriveReplaceTitle: "استبدال اتصال OneDrive؟",
+  oneDriveReplaceBody: "سيؤدي هذا إلى استبدال الاتصال الخاص بـ {account} — وستذهب كل المزامنة إلى الحساب الجديد.",
+  oneDriveReplaceConfirm: "استبدال الاتصال",
+  oneDriveReplaceCancel: "إلغاء",
   sectionTeamAccessTitle: "وصول الفريق",
   sectionTeamAccessBody:
     "ستتوفر الدعوات وتغييرات الأدوار هنا بعد تفعيل إدارة الأعضاء في مساحتك.",
diff --git a/app/_lib/integrations/onedrive/client.ts b/app/_lib/integrations/onedrive/client.ts
index 5afa0a8..5e16a8c 100644
--- a/app/_lib/integrations/onedrive/client.ts
+++ b/app/_lib/integrations/onedrive/client.ts
@@ -1,9 +1,34 @@
 "use client";
 
+export type OneDriveAccount = { name?: string; email?: string };
+
+export type OneDriveStatus = {
+  /** Workspace connection: all background sync uses it. */
+  connected: boolean;
+  account: OneDriveAccount | null;
+  /** The signed-in user's own connection: manual "Export to OneDrive" only. */
+  personal: { connected: boolean; account: OneDriveAccount | null };
+};
+
+function parseAccount(v: unknown): OneDriveAccount | null {
+  if (!v || typeof v !== "object") return null;
+  const o = v as Record<string, unknown>;
+  const name = typeof o.name === "string" && o.name ? o.name : undefined;
+  const email = typeof o.email === "string" && o.email ? o.email : undefined;
+  return name || email ? { ...(name ? { name } : {}), ...(email ? { email } : {}) } : null;
+}
+
+/** "Name <email>", or whichever part exists. */
+export function formatOneDriveAccount(a: OneDriveAccount | null): string | null {
+  if (!a) return null;
+  if (a.name && a.email) return `${a.name} <${a.email}>`;
+  return a.name ?? a.email ?? null;
+}
+
 export async function fetchOneDriveStatus(args: {
   getIdToken: (forceRefresh?: boolean) => Promise<string>;
   onSessionExpired?: () => void | Promise<void>;
-}): Promise<{ ok: true; connected: boolean; accountEmail?: string } | { ok: false; error: string }> {
+}): Promise<{ ok: true } & OneDriveStatus | { ok: false; error: string }> {
   try {
     const run = async (forceRefresh?: boolean) => {
       const token = await args.getIdToken(forceRefresh);
@@ -17,10 +42,15 @@ export async function fetchOneDriveStatus(args: {
       res = await run(true);
       if (res.status === 401) await args.onSessionExpired?.();
     }
-    const body = (await res.json().catch(() => null)) as { connected?: unknown; accountEmail?: unknown } | null;
+    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
     if (!res.ok) return { ok: false, error: "Could not check OneDrive status." };
-    const accountEmail = typeof body?.accountEmail === "string" ? body.accountEmail : undefined;
-    return { ok: true, connected: body?.connected === true, ...(accountEmail ? { accountEmail } : {}) };
+    const personalRaw = (body?.personal ?? null) as Record<string, unknown> | null;
+    return {
+      ok: true,
+      connected: body?.connected === true,
+      account: parseAccount(body?.account),
+      personal: { connected: personalRaw?.connected === true, account: parseAccount(personalRaw?.account) },
+    };
   } catch {
     return { ok: false, error: "Network error while checking OneDrive." };
   }
diff --git a/app/_lib/integrations/types.ts b/app/_lib/integrations/types.ts
index f70c912..f43d2a6 100644
--- a/app/_lib/integrations/types.ts
+++ b/app/_lib/integrations/types.ts
@@ -4,8 +4,12 @@ export type IntegrationProvider = "oneDrive" | "googleDrive" | "manualDownload"
 
 export type OneDriveIntegrationConfig = {
   enabled: boolean;
+  /** Folder at the drive root of the connected editor's OneDrive. The only place it is set. */
   rootFolderName: string;
+  /** One subfolder per stage, inside rootFolderName. */
   stageFolderMap: Record<CaseStatus, string>;
+  /** Subfolder of rootFolderName for the case page's manual "Export to OneDrive" button. */
+  manualExportFolderName: string;
 };
 
 export type IntegrationConfig = {
diff --git a/app/_lib/org/configs/demoNgo.ts b/app/_lib/org/configs/demoNgo.ts
index 4c4e975..8f8ad15 100644
--- a/app/_lib/org/configs/demoNgo.ts
+++ b/app/_lib/org/configs/demoNgo.ts
@@ -102,6 +102,7 @@ export const demoNgoWorkspaceConfig: WorkspaceConfig = {
         reviewed: "06 Resolved",
         designed: "07 Archive",
       },
+      manualExportFolderName: "Exports",
     },
   },
   deskLabels: {
@@ -403,6 +404,15 @@ export const demoNgoWorkspaceConfig: WorkspaceConfig = {
     oneDriveDiagRunning: "Running…",
     oneDriveDiagButton: "Diagnose connection",
     oneDriveRestrictedNotice: "OneDrive connections are available to workspace owners and admins.",
+    oneDriveWorkspaceLabel: "Workspace sync account",
+    oneDriveWorkspaceHint: "All automatic syncing (new cases, stage moves, DOCX refresh) goes to this account's OneDrive.",
+    oneDrivePersonalLabel: "Your export account",
+    oneDrivePersonalHint: "Used only when you press “Export to OneDrive” on a case.",
+    oneDriveAccountUnknown: "account name unavailable",
+    oneDriveReplaceTitle: "Replace the OneDrive connection?",
+    oneDriveReplaceBody: "This will replace the connection for {account} — all syncing will go to the new account.",
+    oneDriveReplaceConfirm: "Replace connection",
+    oneDriveReplaceCancel: "Cancel",
     sectionTeamAccessTitle: "Team access",
     sectionTeamAccessBody:
       "Invitations and role changes will be available here once member management is turned on for your workspace.",
diff --git a/app/_lib/org/configs/factsd.ts b/app/_lib/org/configs/factsd.ts
index 8762089..6e3cfe9 100644
--- a/app/_lib/org/configs/factsd.ts
+++ b/app/_lib/org/configs/factsd.ts
@@ -424,6 +424,15 @@ const settingsLabels: WorkspaceSettingsLabels = {
   oneDriveDiagRunning: "Running…",
   oneDriveDiagButton: "Diagnose connection",
   oneDriveRestrictedNotice: "OneDrive connections are available to workspace owners and admins.",
+  oneDriveWorkspaceLabel: "Workspace sync account",
+  oneDriveWorkspaceHint: "All automatic syncing (new cases, stage moves, DOCX refresh) goes to this account's OneDrive.",
+  oneDrivePersonalLabel: "Your export account",
+  oneDrivePersonalHint: "Used only when you press “Export to OneDrive” on a case.",
+  oneDriveAccountUnknown: "account name unavailable",
+  oneDriveReplaceTitle: "Replace the OneDrive connection?",
+  oneDriveReplaceBody: "This will replace the connection for {account} — all syncing will go to the new account.",
+  oneDriveReplaceConfirm: "Replace connection",
+  oneDriveReplaceCancel: "Cancel",
   sectionTeamAccessTitle: "Team access",
   sectionTeamAccessBody:
     "Invitations and role changes will be available here once member management is turned on for your workspace.",
@@ -464,20 +473,19 @@ export const factsdWorkspaceConfig: WorkspaceConfig = {
   integrations: {
     exportProvider: "manualDownload",
     oneDrive: {
-      // TEST: using SecureDesk-Test in Mohamed's personal OneDrive.
-      // Production: change rootFolderName to "Atar Editorial/Editorial - Arabic"
-      // (or the full path from Arif Sawi's drive root) and re-enable.
       enabled: true,
-      rootFolderName: "SecureDesk-Test",
+      rootFolderName: "dashboard test",
+      // Same Arabic stage names as the board (app/_lib/i18n/ar.ts). No numeric prefix.
       stageFolderMap: {
-        incoming: "incoming",
-        raw: "raw",
-        first_edit: "first edit",
-        second_edit: "second edit",
-        in_review: "in_review",
-        reviewed: "reviewed",
-        designed: "designed",
+        incoming: "التقديم",
+        raw: "مواد خام",
+        first_edit: "تحرير أول",
+        second_edit: "تحرير ثاني",
+        in_review: "تصحيح",
+        reviewed: "مصحح",
+        designed: "مصمم",
       },
+      manualExportFolderName: "Exports",
     },
   },
   deskLabels,
diff --git a/app/_lib/org/types.ts b/app/_lib/org/types.ts
index b7308cc..727407f 100644
--- a/app/_lib/org/types.ts
+++ b/app/_lib/org/types.ts
@@ -356,6 +356,16 @@ export type WorkspaceSettingsLabels = {
   oneDriveDiagRunning: string;
   oneDriveDiagButton: string;
   oneDriveRestrictedNotice: string;
+  oneDriveWorkspaceLabel: string;
+  oneDriveWorkspaceHint: string;
+  oneDrivePersonalLabel: string;
+  oneDrivePersonalHint: string;
+  oneDriveAccountUnknown: string;
+  oneDriveReplaceTitle: string;
+  /** Contains {account}. */
+  oneDriveReplaceBody: string;
+  oneDriveReplaceConfirm: string;
+  oneDriveReplaceCancel: string;
   sectionTeamAccessTitle: string;
   sectionTeamAccessBody: string;
 };
diff --git a/app/_lib/server/onedriveTokenStore.ts b/app/_lib/server/onedriveTokenStore.ts
index b07b8fa..1c4d0ac 100644
--- a/app/_lib/server/onedriveTokenStore.ts
+++ b/app/_lib/server/onedriveTokenStore.ts
@@ -11,8 +11,31 @@ export type OneDriveOAuthTokenSet = {
   expires_at: string; // ISO
   scope?: string;
   token_type?: string;
+  /** Microsoft account this workspace connection belongs to (from Graph /me at connect time). */
+  account_email?: string;
+  account_name?: string;
+  provider_user_id?: string;
+  connected_at?: string; // ISO
+  /** Desk uid of the owner/admin who connected it. */
+  connected_by_uid?: string;
 };
 
+/** Keeps the account identity of `prev` on a refreshed token set (refresh responses carry none). */
+export function withWorkspaceAccountIdentity(
+  prev: OneDriveOAuthTokenSet,
+  next: OneDriveOAuthTokenSet,
+): OneDriveOAuthTokenSet {
+  return {
+    ...next,
+    refresh_token: next.refresh_token ?? prev.refresh_token,
+    account_email: prev.account_email,
+    account_name: prev.account_name,
+    provider_user_id: prev.provider_user_id,
+    connected_at: prev.connected_at,
+    connected_by_uid: prev.connected_by_uid,
+  };
+}
+
 type StoredOneDriveTokenDoc = {
   provider: "oneDrive";
   encrypted: string;
@@ -99,6 +122,11 @@ export async function getOneDriveTokenSet(): Promise<OneDriveOAuthTokenSet | nul
     expires_at: o.expires_at,
     scope: typeof o.scope === "string" ? o.scope : undefined,
     token_type: typeof o.token_type === "string" ? o.token_type : undefined,
+    account_email: typeof o.account_email === "string" ? o.account_email : undefined,
+    account_name: typeof o.account_name === "string" ? o.account_name : undefined,
+    provider_user_id: typeof o.provider_user_id === "string" ? o.provider_user_id : undefined,
+    connected_at: typeof o.connected_at === "string" ? o.connected_at : undefined,
+    connected_by_uid: typeof o.connected_by_uid === "string" ? o.connected_by_uid : undefined,
   };
 }
 
diff --git a/app/_lib/server/personalOneDriveTokenStore.ts b/app/_lib/server/personalOneDriveTokenStore.ts
index 501431f..2f21640 100644
--- a/app/_lib/server/personalOneDriveTokenStore.ts
+++ b/app/_lib/server/personalOneDriveTokenStore.ts
@@ -10,6 +10,7 @@ export type PersonalOneDriveTokenSet = {
   expiresAt: string; // ISO
   connectedAt: string; // ISO
   accountEmail?: string;
+  accountName?: string;
   providerUserId?: string;
 };
 
@@ -92,6 +93,7 @@ export async function getPersonalOneDriveToken(uid: string): Promise<PersonalOne
     expiresAt: o.expiresAt,
     connectedAt: o.connectedAt,
     accountEmail: typeof o.accountEmail === "string" ? o.accountEmail : undefined,
+    accountName: typeof o.accountName === "string" ? o.accountName : undefined,
     providerUserId: typeof o.providerUserId === "string" ? o.providerUserId : undefined,
   };
 }
diff --git a/app/_lib/server/submissionOneDriveSyncServer.ts b/app/_lib/server/submissionOneDriveSyncServer.ts
index 97c8685..3e884e3 100644
--- a/app/_lib/server/submissionOneDriveSyncServer.ts
+++ b/app/_lib/server/submissionOneDriveSyncServer.ts
@@ -5,7 +5,7 @@ import type { CaseStatus, SubmissionAttachment, WorkspaceCase } from "@/app/_lib
 import { extractDecryptedFiling } from "@/app/_lib/decryptedSubmissionReadout";
 import { getSubmissionDisplay } from "@/app/_lib/items/getSubmissionDisplay";
 import { mapSubmissionToItem } from "@/app/_lib/items/mapSubmissionToItem";
-import { safeExportName } from "@/app/_lib/integrations/safeExportName";
+import { oneDrivePathSegment, oneDriveStageFolderPath } from "@/app/_lib/integrations/oneDrivePaths";
 import { getWorkspaceConfig } from "@/app/_lib/org/getWorkspaceConfig";
 import { decryptEncryptedPayloadFieldToJson } from "@/app/_lib/server/decryptEncryptedPayload";
 import { getAdminFirestore } from "@/app/_lib/server/firebaseAdmin";
@@ -37,31 +37,23 @@ function isOneDriveEnabled(): boolean {
 }
 
 /**
- * Build the drive-relative folder path for a given stage.
- * e.g. "SecureDesk-Test/raw"
- *
- * Reads directly from oneDrive.rootFolderName + oneDrive.stageFolderMap so
- * the path is always correct regardless of what exportProvider is set to.
- * (exportProvider controls the UI export button; this sync runs independently.)
+ * Build the drive-relative folder path for a given stage: "<root>/<stage>".
+ * Root and stage names come only from integrations.oneDrive in the workspace config,
+ * regardless of exportProvider (exportProvider controls the UI export adapter; this
+ * sync runs independently).
  */
 function buildStageFolderPath(status: CaseStatus): string {
-  const cfg = getWorkspaceConfig().integrations.oneDrive;
-  if (!cfg) throw new Error("OneDrive config (integrations.oneDrive) is not defined in workspace config.");
-  const root = safeExportName(cfg.rootFolderName, { maxLen: 128 });
-  const stageName = cfg.stageFolderMap[status];
-  const folder = safeExportName(stageName ?? status, { maxLen: 60 });
-  return `${root}/${folder}`;
+  return oneDriveStageFolderPath(status);
 }
 
 /**
- * Build the drive path for a submission's subfolder.
- * e.g. "SecureDesk-Test/raw/CASE-WCVXC"
+ * Build the drive path for a submission's subfolder: "<root>/<stage>/<case folder>".
  *
  * All files for a submission (DOCX + attachments) live inside this subfolder.
  * Moving a stage = moving this subfolder, which carries all contents with it.
  */
 function buildSubmissionFolderPath(status: CaseStatus, folderName: string): string {
-  const safeName = safeExportName(folderName, { maxLen: 60 });
+  const safeName = oneDrivePathSegment(folderName, { maxLen: 60, fallback: "case" });
   return `${buildStageFolderPath(status)}/${safeName}`;
 }
 
@@ -83,7 +75,7 @@ async function buildFolderName(
       const json = decryptEncryptedPayloadFieldToJson(encryptedPayload);
       const filing = extractDecryptedFiling(json);
       const title = filing?.title?.trim();
-      if (title) return safeExportName(title, { maxLen: 60 });
+      if (title) return oneDrivePathSegment(title, { maxLen: 60, fallback: "case" });
     } catch { /* fall through to ref fallback */ }
   }
   const ref = display.displayRef?.trim();
@@ -120,7 +112,7 @@ async function uploadAttachmentsToFolder(args: {
   for (const att of args.attachments) {
     if (!att.storagePath?.trim()) continue;
     // Use original filename; sanitize for OneDrive path safety only.
-    const safeName = safeExportName(att.name || att.id || "attachment", { maxLen: 120 });
+    const safeName = oneDrivePathSegment(att.name || att.id || "attachment", { maxLen: 120, fallback: "attachment" });
     const filePath = `${args.folderPath}/${safeName}`;
     const bytes = await downloadAttachmentFromSupabase(att.storagePath);
     if (!bytes) continue; // download failed — skip silently
diff --git a/app/_lib/server/workspaceOneDriveGraph.ts b/app/_lib/server/workspaceOneDriveGraph.ts
index 8cccb06..1ad781c 100644
--- a/app/_lib/server/workspaceOneDriveGraph.ts
+++ b/app/_lib/server/workspaceOneDriveGraph.ts
@@ -1,4 +1,5 @@
 import "server-only";
+import { encodeOneDrivePath } from "@/app/_lib/integrations/oneDrivePaths";
 
 const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
 
@@ -8,17 +9,8 @@ export type GraphFileItem = {
   webUrl: string | null;
 };
 
-/**
- * Encode a drive-relative path for the Graph API.
- * Each path segment is percent-encoded but slashes are preserved as separators.
- * e.g. "Atar Editorial/Editorial - Arabic/incoming" → "Atar%20Editorial/Editorial%20-%20Arabic/incoming"
- */
-function encodeDrivePath(path: string): string {
-  return path
-    .split("/")
-    .map((seg) => encodeURIComponent(seg))
-    .join("/");
-}
+/** Per-segment percent-encoding (Arabic-safe); shared with the export routes. */
+const encodeDrivePath = encodeOneDrivePath;
 
 function extractGraphError(json: unknown): string | null {
   if (!json || typeof json !== "object") return null;
@@ -216,7 +208,7 @@ export async function graphCopyItemAndWait(args: {
   accessToken: string;
   /** Graph item ID of the item to copy. */
   itemId: string;
-  /** Drive-relative path of the destination folder, e.g. "SecureDesk-Test/raw" */
+  /** Drive-relative path of the destination folder, e.g. "<root>/<stage>" */
   destinationFolderPath: string;
   /** Name for the copy in the destination folder. */
   newName: string;
@@ -310,7 +302,7 @@ export async function graphCopyItemAndWait(args: {
  */
 export async function graphEnsureFolder(args: {
   accessToken: string;
-  /** Drive-relative folder path, e.g. "SecureDesk-Test/raw" */
+  /** Drive-relative folder path, e.g. "<root>/<stage>" */
   folderPath: string;
 }): Promise<GraphFileItem> {
   // Fast path — folder already exists.
diff --git a/app/_lib/server/workspaceOneDriveToken.ts b/app/_lib/server/workspaceOneDriveToken.ts
index a5a841b..9b52ee2 100644
--- a/app/_lib/server/workspaceOneDriveToken.ts
+++ b/app/_lib/server/workspaceOneDriveToken.ts
@@ -1,6 +1,6 @@
 import "server-only";
 
-import { getOneDriveTokenSet, setOneDriveTokenSet } from "@/app/_lib/server/onedriveTokenStore";
+import { getOneDriveTokenSet, setOneDriveTokenSet, withWorkspaceAccountIdentity } from "@/app/_lib/server/onedriveTokenStore";
 import { refreshAccessToken } from "@/app/_lib/server/microsoftDelegatedOAuth";
 
 /**
@@ -30,14 +30,14 @@ export async function getValidWorkspaceAccessToken(): Promise<string | null> {
     const expiresAt = new Date(
       Date.now() + Math.max(30, refreshed.expiresIn ?? 3600) * 1000,
     ).toISOString();
-    const tokenSet = {
+    const tokenSet = withWorkspaceAccountIdentity(token, {
       access_token: refreshed.accessToken,
       refresh_token: refreshed.refreshToken ?? token.refresh_token,
       expires_in: refreshed.expiresIn,
       expires_at: expiresAt,
       scope: refreshed.scope,
       token_type: refreshed.tokenType,
-    };
+    });
     await setOneDriveTokenSet(tokenSet);
     return tokenSet.access_token;
   } catch {
diff --git a/app/api/admin/onedrive/test/route.ts b/app/api/admin/onedrive/test/route.ts
index 9ce552c..ae97981 100644
--- a/app/api/admin/onedrive/test/route.ts
+++ b/app/api/admin/onedrive/test/route.ts
@@ -4,7 +4,7 @@ import { getWorkspaceConfig } from "@/app/_lib/org/getWorkspaceConfig";
 import { getOneDriveTokenSet } from "@/app/_lib/server/onedriveTokenStore";
 import { getValidWorkspaceAccessToken } from "@/app/_lib/server/workspaceOneDriveToken";
 import { graphListFolderChildren } from "@/app/_lib/server/workspaceOneDriveGraph";
-import { safeExportName } from "@/app/_lib/integrations/safeExportName";
+import { oneDriveAllStageFolderPaths, oneDriveManualExportFolderPath, oneDriveRootPath } from "@/app/_lib/integrations/oneDrivePaths";
 
 export const runtime = "nodejs";
 
@@ -39,7 +39,8 @@ export async function GET(request: NextRequest) {
   const cfg = getWorkspaceConfig().integrations;
   report.exportProvider = cfg.exportProvider;
   report.oneDriveEnabled = cfg.oneDrive?.enabled ?? false;
-  report.oneDriveRootFolder = cfg.oneDrive?.rootFolderName ?? null;
+  report.oneDriveRootFolder = cfg.oneDrive ? oneDriveRootPath() : null;
+  report.manualExportFolder = cfg.oneDrive ? oneDriveManualExportFolderPath() : null;
   report.isOneDriveEnabled =
     cfg.exportProvider === "oneDrive" || cfg.oneDrive?.enabled === true;
 
@@ -69,7 +70,7 @@ export async function GET(request: NextRequest) {
 
   // Step 5: if we have a token, probe the root folder
   if (accessToken && cfg.oneDrive?.rootFolderName) {
-    const root = safeExportName(cfg.oneDrive.rootFolderName, { maxLen: 128 });
+    const root = oneDriveRootPath();
     try {
       const children = await graphListFolderChildren({
         accessToken,
@@ -81,11 +82,9 @@ export async function GET(request: NextRequest) {
     }
 
     // Step 6: probe each stage folder
-    const stageFolderMap = cfg.oneDrive.stageFolderMap ?? {};
+    // Same path builder as the sync, so Diagnose shows exactly where files go.
     const stageProbes: Record<string, unknown> = {};
-    for (const [stage, folderName] of Object.entries(stageFolderMap)) {
-      const safeName = safeExportName(folderName, { maxLen: 60 });
-      const folderPath = `${root}/${safeName}`;
+    for (const { stage, path: folderPath } of oneDriveAllStageFolderPaths()) {
       try {
         const children = await graphListFolderChildren({ accessToken, folderPath });
         stageProbes[stage] = `ok (${children.length} file(s)) → "${folderPath}"`;
diff --git a/app/api/admin/submissions/[id]/export-onedrive/route.ts b/app/api/admin/submissions/[id]/export-onedrive/route.ts
index 9e666d9..b331a7b 100644
--- a/app/api/admin/submissions/[id]/export-onedrive/route.ts
+++ b/app/api/admin/submissions/[id]/export-onedrive/route.ts
@@ -2,6 +2,7 @@ import { NextRequest, NextResponse } from "next/server";
 import { extractDecryptedFiling } from "@/app/_lib/decryptedSubmissionReadout";
 import { getSubmissionDisplay } from "@/app/_lib/items/getSubmissionDisplay";
 import { mapSubmissionToItem } from "@/app/_lib/items/mapSubmissionToItem";
+import { encodeOneDrivePath, oneDriveManualExportFolderPath, oneDrivePathSegment } from "@/app/_lib/integrations/oneDrivePaths";
 import { mayShowDecryptUi } from "@/app/_lib/rbac";
 import { requireActiveAdmin } from "@/app/_lib/server/adminApiAuth";
 import { decryptEncryptedPayloadFieldToJson } from "@/app/_lib/server/decryptEncryptedPayload";
@@ -32,8 +33,9 @@ function buildOneDriveDocxName(displayTitle: string): string {
 }
 
 async function putDocxToOneDrive(args: { accessToken: string; filename: string; bytes: Uint8Array }) {
-  const folder = "Secure Desk Exports";
-  const path = `${encodeURIComponent(folder)}/${encodeURIComponent(args.filename)}`;
+  // "<root>/<manual export folder>" from the workspace config, in the exporting editor's own
+  // OneDrive. Graph creates missing parent folders on a path PUT.
+  const path = encodeOneDrivePath(`${oneDriveManualExportFolderPath()}/${oneDrivePathSegment(args.filename, { maxLen: 160, fallback: "Report.docx" })}`);
   const url = `https://graph.microsoft.com/v1.0/me/drive/root:/${path}:/content`;
   const res = await fetch(url, {
     method: "PUT",
diff --git a/app/api/integrations/onedrive/callback/route.ts b/app/api/integrations/onedrive/callback/route.ts
index 553c20f..dfda60a 100644
--- a/app/api/integrations/onedrive/callback/route.ts
+++ b/app/api/integrations/onedrive/callback/route.ts
@@ -3,6 +3,7 @@ import { exchangeAuthCode } from "@/app/_lib/server/microsoftDelegatedOAuth";
 import { consumeAuthState, setPersonalOneDriveToken } from "@/app/_lib/server/personalOneDriveTokenStore";
 import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
 import { setOneDriveTokenSet } from "@/app/_lib/server/onedriveTokenStore";
+import { fetchMicrosoftIdentity } from "@/app/_lib/server/microsoftProfile";
 
 export const runtime = "nodejs";
 
@@ -30,28 +31,17 @@ export async function GET(request: NextRequest) {
     const token = await exchangeAuthCode({ code, codeVerifier: pending.codeVerifier });
     const expiresAt = new Date(Date.now() + Math.max(30, token.expiresIn ?? 3600) * 1000).toISOString();
 
-    // Fetch account identity for display (email/id), without storing raw tokens client-side.
-    let accountEmail: string | undefined;
-    let providerUserId: string | undefined;
-    try {
-      const meRes = await fetch("https://graph.microsoft.com/v1.0/me", {
-        headers: { Authorization: `Bearer ${token.accessToken}` },
-      });
-      const me = (await meRes.json().catch(() => null)) as Record<string, unknown> | null;
-      if (me && typeof me.id === "string") providerUserId = me.id;
-      const email = typeof me?.mail === "string" ? me.mail : typeof me?.userPrincipalName === "string" ? me.userPrincipalName : null;
-      if (email) accountEmail = email;
-    } catch {
-      /* ignore */
-    }
-
+    // Account identity for display in Settings (name + email). Raw tokens never reach the client.
+    const identity = await fetchMicrosoftIdentity(token.accessToken);
+    const connectedAt = new Date().toISOString();
     await setPersonalOneDriveToken(pending.uid, {
       accessToken: token.accessToken,
       refreshToken: token.refreshToken,
       expiresAt,
-      connectedAt: new Date().toISOString(),
-      accountEmail,
-      providerUserId,
+      connectedAt,
+      accountEmail: identity.email,
+      accountName: identity.name,
+      providerUserId: identity.id,
     });
 
     // For owners and admins, promote this connection to the workspace-level token store.
@@ -68,6 +58,11 @@ export async function GET(request: NextRequest) {
         expires_in: token.expiresIn,
         scope: token.scope,
         token_type: token.tokenType,
+        account_email: identity.email,
+        account_name: identity.name,
+        provider_user_id: identity.id,
+        connected_at: connectedAt,
+        connected_by_uid: pending.uid,
       });
     }
 
diff --git a/app/api/integrations/onedrive/status/route.ts b/app/api/integrations/onedrive/status/route.ts
index bffe6a9..607af21 100644
--- a/app/api/integrations/onedrive/status/route.ts
+++ b/app/api/integrations/onedrive/status/route.ts
@@ -1,20 +1,30 @@
 import { NextRequest, NextResponse } from "next/server";
-import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
 import { requireFirebaseUser } from "@/app/_lib/server/userApiAuth";
+import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
 import { getOneDriveTokenSet } from "@/app/_lib/server/onedriveTokenStore";
+import { getPersonalOneDriveToken } from "@/app/_lib/server/personalOneDriveTokenStore";
+import { getValidWorkspaceAccessToken } from "@/app/_lib/server/workspaceOneDriveToken";
+import { fetchMicrosoftIdentity, type MicrosoftAccountIdentity } from "@/app/_lib/server/microsoftProfile";
 
 export const runtime = "nodejs";
 
+type AccountOut = { name?: string; email?: string } | null;
+
+function accountOut(id: MicrosoftAccountIdentity | null | undefined): AccountOut {
+  if (!id || (!id.name && !id.email)) return null;
+  return { ...(id.name ? { name: id.name } : {}), ...(id.email ? { email: id.email } : {}) };
+}
+
 /**
  * GET /api/integrations/onedrive/status
  *
- * Returns whether the WORKSPACE-level OneDrive token is present and usable.
- * This is the token that background sync operations (stage moves, pull-sync)
- * actually use — not the personal token.
- *
- * Previously this checked the personal token, which created a false "Connected"
- * state: the personal token could exist while the workspace token was never
- * saved (e.g. due to a missing INTEGRATIONS_TOKEN_SECRET env var).
+ * Owner/admin only. Returns:
+ * - `connected` + `account`: the WORKSPACE connection (settings/integrations.oneDrive), which all
+ *   background sync uses (new-case upload, stage moves, DOCX refresh).
+ * - `personal`: the caller's own connection (integrations/onedrive/users/{uid}), used only by the
+ *   case page's manual "Export to OneDrive".
+ * Account = Microsoft display name + email. Stored at connect time; for connections made before
+ * that was stored, it is read live from Graph /me with the existing token. Tokens are never returned.
  */
 export async function GET(request: NextRequest) {
   const auth = await requireFirebaseUser(request);
@@ -23,35 +33,45 @@ export async function GET(request: NextRequest) {
 
   const role = await fetchWorkspaceRole(user.uid);
   if (role !== "owner" && role !== "admin") {
-    return NextResponse.json({ connected: false }, { status: 200 });
+    return NextResponse.json({ connected: false, account: null, personal: { connected: false, account: null } }, { status: 200 });
   }
 
+  let connected = false;
+  let account: AccountOut = null;
+  let configError: string | undefined;
   try {
     const token = await getOneDriveTokenSet();
-    if (!token) {
-      return NextResponse.json({ connected: false }, { status: 200 });
+    if (token) {
+      const expiresAt = new Date(token.expires_at).getTime();
+      connected = !!token.refresh_token || (!Number.isNaN(expiresAt) && expiresAt > Date.now());
+      account = accountOut({ name: token.account_name, email: token.account_email });
+      if (connected && !account) {
+        const access = await getValidWorkspaceAccessToken();
+        if (access) account = accountOut(await fetchMicrosoftIdentity(access));
+      }
     }
-
-    const expiresAt = new Date(token.expires_at).getTime();
-    const isUsable = !!token.refresh_token || (!Number.isNaN(expiresAt) && expiresAt > Date.now());
-
-    const accountEmail = (() => {
-      // Best-effort: email isn't stored on the workspace token but may be
-      // derivable in future. For now return undefined.
-      return undefined;
-    })();
-
-    return NextResponse.json(
-      { connected: isUsable, ...(accountEmail ? { accountEmail } : {}) },
-      { status: 200 },
-    );
   } catch (e) {
     // Most likely: INTEGRATIONS_TOKEN_SECRET is not set on this environment.
-    const msg = e instanceof Error ? e.message : String(e);
-    console.error("[OneDrive status]", msg);
-    return NextResponse.json(
-      { connected: false, configError: "Token storage is misconfigured. Check server environment." },
-      { status: 200 },
-    );
+    console.error("[OneDrive status]", e instanceof Error ? e.message : String(e));
+    configError = "Token storage is misconfigured. Check server environment.";
   }
+
+  let personal: { connected: boolean; account: AccountOut } = { connected: false, account: null };
+  try {
+    const p = await getPersonalOneDriveToken(user.uid);
+    if (p) {
+      const expiresAt = new Date(p.expiresAt).getTime();
+      const live = !Number.isNaN(expiresAt) && expiresAt > Date.now() + 30_000;
+      let pAccount = accountOut({ name: p.accountName, email: p.accountEmail });
+      if (!pAccount && live) pAccount = accountOut(await fetchMicrosoftIdentity(p.accessToken));
+      personal = { connected: !!p.refreshToken || live, account: pAccount };
+    }
+  } catch {
+    /* personal status is informational only */
+  }
+
+  return NextResponse.json(
+    { connected, account, personal, ...(configError ? { configError } : {}) },
+    { status: 200 },
+  );
 }
diff --git a/app/api/integrations/onedrive/upload/route.ts b/app/api/integrations/onedrive/upload/route.ts
index 97bff14..fd55d92 100644
--- a/app/api/integrations/onedrive/upload/route.ts
+++ b/app/api/integrations/onedrive/upload/route.ts
@@ -3,13 +3,12 @@ import { FieldValue } from "firebase-admin/firestore";
 import { extractDecryptedFiling } from "@/app/_lib/decryptedSubmissionReadout";
 import { getSubmissionDisplay } from "@/app/_lib/items/getSubmissionDisplay";
 import { mapSubmissionToItem } from "@/app/_lib/items/mapSubmissionToItem";
-import { getExportDestinationForStage } from "@/app/_lib/integrations/getExportDestinationForStage";
-import { safeExportName } from "@/app/_lib/integrations/safeExportName";
+import { encodeOneDrivePath, oneDrivePathSegment, oneDriveStageFolderPath } from "@/app/_lib/integrations/oneDrivePaths";
 import { mayShowDecryptUi } from "@/app/_lib/rbac";
 import { requireActiveAdmin } from "@/app/_lib/server/adminApiAuth";
 import { decryptEncryptedPayloadFieldToJson } from "@/app/_lib/server/decryptEncryptedPayload";
 import { getAdminFirestore } from "@/app/_lib/server/firebaseAdmin";
-import { getOneDriveTokenSet, setOneDriveTokenSet } from "@/app/_lib/server/onedriveTokenStore";
+import { getOneDriveTokenSet, setOneDriveTokenSet, withWorkspaceAccountIdentity } from "@/app/_lib/server/onedriveTokenStore";
 import { refreshAccessToken } from "@/app/_lib/server/onedriveOAuth";
 import { logSubmissionAudit } from "@/app/_lib/server/logSubmissionAudit";
 import {
@@ -107,7 +106,7 @@ export async function POST(request: NextRequest) {
       if (!token.refresh_token) {
         return NextResponse.json({ error: "OneDrive connection expired. Please reconnect." }, { status: 409 });
       }
-      token = await refreshAccessToken(token.refresh_token);
+      token = withWorkspaceAccountIdentity(token, await refreshAccessToken(token.refresh_token));
       await setOneDriveTokenSet(token);
     }
 
@@ -135,11 +134,8 @@ export async function POST(request: NextRequest) {
 
     const filename = buildExportDocxFilename(display);
     const fallback = asciiFallbackExportFilename(display);
-    const dest = getExportDestinationForStage(workspaceCase.status);
-    const root = safeExportName(dest.rootFolderName || "Secure Desk Exports", { maxLen: 60 });
-    const folder = safeExportName(dest.folderName || "DOCX", { maxLen: 60 });
-    const finalName = filename || fallback;
-    const path = `${encodeURIComponent(root)}/${encodeURIComponent(folder)}/${encodeURIComponent(finalName)}`;
+    const finalName = oneDrivePathSegment(filename || fallback, { maxLen: 160, fallback });
+    const path = encodeOneDrivePath(`${oneDriveStageFolderPath(workspaceCase.status)}/${finalName}`);
 
     const uploaded = await putDocxToOneDrive({ accessToken: token.access_token, path, bytes: new Uint8Array(buffer) });
 
diff --git a/scripts/seed-workspace-owner.mjs b/scripts/seed-workspace-owner.mjs
index 0ef0f8c..85d76ab 100644
--- a/scripts/seed-workspace-owner.mjs
+++ b/scripts/seed-workspace-owner.mjs
@@ -6,7 +6,7 @@
  *   2. FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY  — legacy trio
  *
  * Usage:
- *   node scripts/seed-workspace-owner.mjs eldabyk@gmail.com
+ *   node scripts/seed-workspace-owner.mjs <email>
  *
  * The account must already exist in Firebase Auth (password sign-in).
  */
@@ -14,7 +14,11 @@ import { cert, getApps, initializeApp } from "firebase-admin/app";
 import { getAuth } from "firebase-admin/auth";
 import { getFirestore } from "firebase-admin/firestore";
 
-const emailArg = process.argv[2] || "eldabyk@gmail.com";
+const emailArg = process.argv[2];
+if (!emailArg) {
+  console.error("Usage: node scripts/seed-workspace-owner.mjs <email>");
+  process.exit(1);
+}
 
 function initAdmin() {
   if (getApps()[0]) return;
diff --git a/app/_lib/integrations/oneDrivePaths.ts b/app/_lib/integrations/oneDrivePaths.ts
new file mode 100644
index 0000000..28c5c4a
--- /dev/null
+++ b/app/_lib/integrations/oneDrivePaths.ts
@@ -0,0 +1,62 @@
+import type { CaseStatus } from "@/app/_lib/caseWorkspaceModel";
+import { getWorkspaceConfig } from "@/app/_lib/org/getWorkspaceConfig";
+import type { OneDriveIntegrationConfig } from "@/app/_lib/integrations/types";
+
+/**
+ * One OneDrive path segment (a folder or file name), safe for any script, Arabic included.
+ *
+ * Unlike safeExportName (ASCII-only), this keeps letters in every language and only removes
+ * what OneDrive rejects: \ / : * ? " < > | #, control characters, and leading/trailing dots
+ * or spaces. NFC keeps Arabic letters with hamza/madda as single code points, so the same
+ * name always maps to the same folder. Percent-encoding for Graph happens per segment in
+ * encodeDrivePath (workspaceOneDriveGraph.ts) and in the export route.
+ */
+export function oneDrivePathSegment(input: string, opts?: { maxLen?: number; fallback?: string }): string {
+  const maxLen = opts?.maxLen ?? 120;
+  const fallback = opts?.fallback ?? "export";
+  const cleaned = (input ?? "")
+    .normalize("NFC")
+    .replace(/[\\/:*?"<>|#\u0000-\u001f\u007f]+/g, " ")
+    .replace(/\s+/g, " ")
+    .trim();
+  const cut = Array.from(cleaned).slice(0, Math.max(1, maxLen)).join("");
+  const trimmed = cut.replace(/^[\s.]+|[\s.]+$/g, "");
+  return trimmed || fallback;
+}
+
+function oneDriveConfig(): OneDriveIntegrationConfig {
+  const cfg = getWorkspaceConfig().integrations.oneDrive;
+  if (!cfg) throw new Error("OneDrive config (integrations.oneDrive) is not defined in workspace config.");
+  return cfg;
+}
+
+/** Drive-relative root folder, from the workspace config only. */
+export function oneDriveRootPath(): string {
+  return oneDrivePathSegment(oneDriveConfig().rootFolderName, { maxLen: 128, fallback: "Secure Desk" });
+}
+
+/** "<root>/<stage folder>" for a case status. */
+export function oneDriveStageFolderPath(status: CaseStatus): string {
+  const stageName = oneDriveConfig().stageFolderMap[status];
+  return `${oneDriveRootPath()}/${oneDrivePathSegment(stageName ?? status, { maxLen: 60, fallback: status })}`;
+}
+
+/** "<root>/<manual export folder>" for the case page's "Export to OneDrive" button. */
+export function oneDriveManualExportFolderPath(): string {
+  const name = oneDriveConfig().manualExportFolderName;
+  return `${oneDriveRootPath()}/${oneDrivePathSegment(name, { maxLen: 60, fallback: "Exports" })}`;
+}
+
+/** Every stage folder path, in workflow order (used by Settings → Diagnose). */
+export function oneDriveAllStageFolderPaths(): { stage: CaseStatus; path: string }[] {
+  const map = oneDriveConfig().stageFolderMap;
+  return (Object.keys(map) as CaseStatus[]).map((stage) => ({ stage, path: oneDriveStageFolderPath(stage) }));
+}
+
+/** Percent-encode a drive-relative path for Graph, segment by segment (slashes kept). */
+export function encodeOneDrivePath(path: string): string {
+  return path
+    .split("/")
+    .map((seg) => encodeURIComponent(seg))
+    .join("/");
+}
diff --git a/app/_lib/server/microsoftProfile.ts b/app/_lib/server/microsoftProfile.ts
new file mode 100644
index 0000000..807f748
--- /dev/null
+++ b/app/_lib/server/microsoftProfile.ts
@@ -0,0 +1,39 @@
+import "server-only";
+
+export type MicrosoftAccountIdentity = {
+  /** Graph displayName. */
+  name?: string;
+  /** Graph mail, or userPrincipalName when mail is empty. */
+  email?: string;
+  /** Graph user id. */
+  id?: string;
+};
+
+/**
+ * Reads the signed-in Microsoft account's display name and email from Graph /me.
+ * Best-effort: returns an empty object on any failure. Never returns or logs the token.
+ */
+export async function fetchMicrosoftIdentity(accessToken: string): Promise<MicrosoftAccountIdentity> {
+  try {
+    const res = await fetch("https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName", {
+      headers: { Authorization: `Bearer ${accessToken}` },
+      cache: "no-store",
+    });
+    if (!res.ok) return {};
+    const me = (await res.json().catch(() => null)) as Record<string, unknown> | null;
+    if (!me) return {};
+    const email =
+      typeof me.mail === "string" && me.mail
+        ? me.mail
+        : typeof me.userPrincipalName === "string" && me.userPrincipalName
+          ? me.userPrincipalName
+          : undefined;
+    return {
+      name: typeof me.displayName === "string" && me.displayName ? me.displayName : undefined,
+      email,
+      id: typeof me.id === "string" ? me.id : undefined,
+    };
+  } catch {
+    return {};
+  }
+}
```
