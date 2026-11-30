# Story title in notifications + whole-folder stage moves (branch `fix/email-title-and-folder-move`, 2026-11-30)

- **Base:** `origin/main` at b38302a ("Merge fix/onedrive-editor-only"). I confirmed that a8ed4c4 is an ancestor before branching.
- **Production:** no reads or writes, and no secrets read or printed.

---

## A. Notifications show the story title

### Where the title comes from
- `app/_lib/server/caseTitleServer.ts` → `resolveCaseTitleServer(workspaceCase)`. It uses the same chain as the case page:
  1. Decrypt `encryptedPayload` (server-only `decryptEncryptedPayload`).
  2. `extractDecryptedFiling`.
  3. `getSubmissionDisplay().displayTitle`.
- The new `getRealSubmissionTitle` returns **null** for placeholder titles ("New incoming report", empty and so on). A failed decrypt also gives null.
- It runs inside the existing `after()` callbacks in `assign-owner` and `workflow-status` (→ designed). The HTTP response isn't delayed, and there are no new env vars.
- Before this change the routes passed `workspaceCase.title`, which is the plain doc field, usually empty or a placeholder because the title is inside the encrypted payload. The notification code ignored it anyway.

### Fallback
- If the title is null, the `{title}` slot gets the case reference, exactly as before:
  - assignment: `referenceFromId(id)`;
  - designed: `referenceCode`, else the doc ID.

### Safety (`app/_lib/notificationText.ts`, shared by server and bell)
- `sanitizeNotificationTitle`:
  - normalises to NFC;
  - removes C0/C1 controls, U+061C, LRM/RLM, LS/PS, U+202A–202E (embeddings and overrides), U+2066–2069 (isolates) and the BOM;
  - collapses whitespace and caps the title at 200 code points with "…".
  - ZWJ/ZWNJ are kept.
- **HTML email:**
  - The body is built with `fillTemplateHtml`, which HTML-escapes both the template and the title. The title is wrapped in `<bdi dir="auto">`.
  - `buildEmailHtml` now also escapes `title`, `ctaLabel`, `ctaUrl` and `footer`. Its `body` parameter became `bodyHtml`, which must already be safe.
- **Plain-text email:** the title is wrapped in FSI…PDI (U+2068/U+2069).
- **Subject:** the whole subject is truncated to 70 code points, ending in "…". The subject gets no bidi marks, because some clients show them as boxes.
- **Bell:**
  - The server stores a sanitised `caseTitle` on the notification doc. It is omitted when unknown.
  - The bell renders it in `<bdi dir="auto" className="notif-title">`, after running the sanitiser again, and falls back to the old LTR ID chip.
  - `.notif-msg` is clamped to 3 lines (`overflow-wrap: anywhere`). `.notif-title` is bold.
  - Older bell items have no `caseTitle`, so they still show the ID.
- **Logging:** no log line contains the title. Notification logs stay as they were (type, path pattern, project, error code). The title isn't in any error message.

### Changed strings (notifications are always sent in Arabic, `getNotificationLabels()`; EN is used in the UI/config)

| Key | EN (factsd + demoNgo) before → after | AR before → after |
|---|---|---|
| `notificationLabels.assignedBody` | "You have been assigned to case {ref}." → "Assigned to you: {title}" | "تم تعيينك على المادة {ref}." → "أُسندت إليك المادة: {title}" |
| `notificationLabels.emailSubjectAssigned` | "Assigned to case {ref}" → "Assigned to you: {title}" | "تم تعيينك على المادة {ref}" → "أُسندت إليك المادة: {title}" |
| `notificationLabels.designedBody` | "Case {ref} is ready to publish." → "Designed: {title}" | "المادة {ref} جاهزة للنشر." → "اكتمل تصميم المادة: {title}" |
| `notificationLabels.emailSubjectDesigned` | "Case {ref} ready to publish" → "Designed: {title}" | "المادة {ref} جاهزة للنشر" → "اكتمل تصميم المادة: {title}" |
| `deskUi.bellAssigned` | "You were assigned {id}" → "Assigned to you: {title}" | "أُسندت إليك المادة {id}" → "أُسندت إليك المادة: {title}" |
| `deskUi.bellDesigned` | "{id} is designed" → "Designed: {title}" | "اكتمل تصميم المادة {id}" → "اكتمل تصميم المادة: {title}" |

- **Unchanged:** the email headings `assignedTitle` ("تم إسناد مادة" / "Case assigned") and `designedTitle` ("اكتمل تصميم مادة" / "Case ready to publish").
- **Unchanged:** the new-submission bell, which is written by the reporter-app Cloud Function and has no title.
- The doc comments in `org/types.ts` now describe `{title}` and the 70-character subject cap.

---

## B. Stage move moves the whole case folder

### What it did before (main at b38302a)
- **New case:**
  - `push-submission` is fired by any owner/admin browser for each newly added doc.
  - It called `pushSubmissionToOneDrive`, which created `<root>/<stage>/<title>/` containing the metadata DOCX **and all attachments**.
  - It stored the folder's ID in `onedriveItemId`, its name in `onedriveFilename` and the DOCX name in `onedriveDocxFilename`.
  - So yes: attachments were uploaded into the case folder, but only on this first push.
- **Stage move:** `moveSubmissionToStageInOneDrive` → `createStageFolder`. It **did not move anything**. It created a *new* folder with the same name in the target stage, uploaded a fresh DOCX and **only `.docx` attachments** (the comment said "PDFs and other files stay in the incoming/ folder"), then overwrote `onedriveItemId` with the new folder's ID.
  - The old folder, with photos, audio, PDFs and the old DOCX, was left in the old stage and never touched again.
  - Each move added another partial copy.
  - That is why only part of a case appeared to move.
  - `graphMoveItemToFolder`, a PATCH-based move, existed but was never called.
- **If the case had no folder yet:** a move uploaded a full folder into the target stage.
- **"Refresh OneDrive DOCX":**
  - It rebuilt the path from the current status and the stored name and PUT the DOCX there. Graph creates missing parents on a path PUT.
  - So if the case's folder wasn't at exactly that path (after a manual move or rename, or the old copy behaviour), refresh **created a second folder** containing only the DOCX.
  - It never looked at `onedriveItemId`.
- **Error logging:** some error messages included the drive path, which contains the story title. The `workflow-status` route logged them (`console.error("[OneDrive sync]", reason)`).

### What it does now (`app/_lib/server/submissionOneDriveSyncServer.ts`, rewritten)
- **One folder per case:** `<root>/<stage>/<case folder>/` holds the DOCX and **every** attachment. Its ID stays in `onedriveItemId`; no new field is needed for the ID.
- **Finding the folder** (`findCaseFolder`):
  1. GET by stored ID (`graphGetItemDetailsById`). This works even if someone renamed it or moved it in OneDrive.
  2. Otherwise, GET by expected path: the stored folder name inside each stage folder, trying from-stage and to-stage first.
  - It returns null only when the item is really gone (404/410, which includes the recycle bin).
  - **Any other Graph error throws**, so a transient failure never leads to a duplicate re-create.
  - Legacy exports that stored only a `.docx` (no folder) are treated as "no folder".
- **Creating the folder** (`ensureCaseFolder`), only when it isn't found:
  - It is created in the stage the case is in *now*, re-read from Firestore, containing the DOCX and all attachments.
  - Creation is **claimed with a Firestore transaction** on the new field `onedriveFolderLockUntil` (epoch ms, 90 s).
  - A concurrent request that loses the claim waits up to about 12 s for the winner's folder ID and uses it. If none appears, it returns "in progress", with no duplicate.
  - The claim is cleared in the same update that stores the folder ID, or on error.
- **Moving** (`placeFolderInCurrentStage`):
  - **One Graph PATCH** of the case folder's `parentReference` (by ID) to the target stage folder. The name is kept and everything inside moves with it.
  - After each move it re-reads the case's status and moves again if the status changed meanwhile, up to 3 rounds. **The last stage wins.**
  - If the folder is already in the right stage, there is no PATCH (idempotent).
- After a move, the DOCX is regenerated **in place** (same stored filename, written by folder ID) so it shows the new stage. A change-log entry is added as before.
- **Name conflicts: I chose "rename".**
  - The move PATCH asks for `@microsoft.graph.conflictBehavior=rename`.
  - OneDrive personal ignores conflictBehavior on move and answers 409. In that case the code retries with an explicit free name: "name (2)" … "(9)".
  - New case folders are created with conflictBehavior `rename` (Graph produces "name 1").
  - Nothing is overwritten or merged. The final name is stored in `onedriveFilename`.
  - I preferred this to "fail" because "fail" would leave the case stuck in the old stage whenever another story has the same title.
- **"Refresh OneDrive DOCX"** (and the automatic refreshes after priority or assignee changes) uses the same lookup:
  - It overwrites the DOCX inside the **existing** folder, by ID.
  - It moves the folder into the current stage if it's in the wrong one.
  - It only creates a folder (with all files) when the case has none. It never creates a second one.
- **Push (new case):** the cheap "already has `onedriveItemId` → skip" check stays, because it runs on every board load. `force` re-uploads into the existing folder instead of making a new one.
- **Logging**, one line per move with no titles or file names:
  - `[onedrive] move case=<id> from=<stage> to=<stage> result=moved|already_there|recreated|skipped|error [type=<…>]`
  - Error types are `get_item_http_<status>_<code>`, `move_http_…`, `create_folder_http_…`, `upload_http_…`, `create_in_progress`, `not_connected`, `not_enabled` and `exception`.
  - Refresh and push log similar lines (`result=updated|updated_and_moved|created|error`).
  - The route no longer logs Graph text.
  - The `reason` returned to the UI is generic, or the HTTP status plus Graph code; it is never a Graph message.
- **New Graph helpers** in `workspaceOneDriveGraph.ts`: `GraphRequestError` (status and code only), `graphGetItemDetailsById`/`ByPath` (with `parentReference`, `folder`), `graphCreateChildFolder`, `graphMoveItemToParent`, `graphUploadFileToFolder` (PUT `/items/{folderId}:/{name}:/content`) and `oneDriveErrorType`. Arabic names are encoded per segment, as before.
- **Route:** `workflow-status` now passes the from-stage (`current`) for the log line.

### Notes
- Attachments still use Graph's simple upload. That limit was already there: files over about 4 MB fail and are skipped silently, the same as before. Large audio or video needs an upload session (see Decisions).
- Old path-based helpers (`graphUploadFile`, `graphMoveItemToFolder`, `graphCopyItemAndWait`, `graphGetItemById`) are no longer used by the sync. They are left exported; delete them later if you want.

---

## Checks
- `npx tsc --noEmit`: exit 0.
- `npm run lint`: exit 0, with **0 problems**. The 2 old unused-symbol warnings in the sync server are gone with the rewrite.
- `npm run build`: exit 0.
- Unit check of `notificationText.ts`, transpiled and run with node against the AR template "أُسندت إليك المادة: {title}":
```
--- plain
 sanitized: "نزوح من الفاشر"
 subject  : "أُسندت إليك المادة: نزوح من الفاشر" len 34
 html     : أُسندت إليك المادة: <bdi dir="auto">نزوح من الفاشر</bdi>
 text     : "أُسندت إليك المادة: ⁨نزوح من الفاشر⁩"
--- html
 sanitized: "<script>alert(1)</script> & \"x\""
 subject  : "أُسندت إليك المادة: <script>alert(1)</script> & \"x\"" len 51
 html     : أُسندت إليك المادة: <bdi dir="auto">&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;</bdi>
 text     : "أُسندت إليك المادة: ⁨<script>alert(1)</script> & \"x\"⁩"
--- bidi
 sanitized: "abc evil x"
 subject  : "أُسندت إليك المادة: abc evil x" len 30
 html     : أُسندت إليك المادة: <bdi dir="auto">abc evil x</bdi>
 text     : "أُسندت إليك المادة: ⁨abc evil x⁩"
--- control
 sanitized: "line1 line2"
 subject  : "أُسندت إليك المادة: line1 line2" len 31
 html     : أُسندت إليك المادة: <bdi dir="auto">line1 line2</bdi>
 text     : "أُسندت إليك المادة: ⁨line1 line2⁩"
--- empty
 sanitized: null
 subject  : "أُسندت إليك المادة: CASE-AB123" len 30
 html     : أُسندت إليك المادة: <bdi dir="auto">CASE-AB123</bdi>
 text     : "أُسندت إليك المادة: ⁨CASE-AB123⁩"
--- long
 sanitized: "عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً"
 subject  : "أُسندت إليك المادة: عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً ع…" len 70
 html     : أُسندت إليك المادة: <bdi dir="auto">عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً</bdi>
 text     : "أُسندت إليك المادة: ⁨عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً عنوان طويل جداً⁩"
```

## C. OneDrive stage folder names without a number prefix (follow-up commit)

`factsd.ts` → `integrations.oneDrive.stageFolderMap` now holds exactly these names, with no number prefix:

| Status | Before | After |
|---|---|---|
| incoming | `1 التقديم` | `تقديم` |
| raw | `2 مواد خام` | `مواد خام` |
| first_edit | `3 تحرير أول` | `تحرير أول` |
| second_edit | `4 تحرير ثاني` | `تحرير ثاني` |
| in_review | `5 تصحيح` | `تصحيح` |
| reviewed | `6 مصحح` | `مصحح` |
| designed | `7 مصمم` | `مصمم` |

**Only the OneDrive folder names changed.**
- The board labels in the UI come from `app/_lib/i18n/ar.ts` and were not touched. The board still says "التقديم".
- `stageFolderMap` is read only by the OneDrive path helpers (`oneDrivePaths.ts`, the sync server's stage list, and the Diagnose route) and by the export-package preview destination. No UI label reads it.

**Order in OneDrive.** Without prefixes, OneDrive sorts the folders alphabetically, not in board order: تحرير أول، تحرير ثاني، تصحيح، تقديم، مصحح، مصمم، مواد خام.

**Folders already created under the old names stay where they are:**
- Any stage folders already created with the numbered names (`1 التقديم`…) remain in OneDrive. New moves go to the unnumbered folders.
- An existing case folder is found by its stored ID, so the next stage move moves it into the new-named stage folder.
- The old stage folders themselves are not deleted or renamed.

**Docs:** the stage table in `ONEDRIVE_AUDIT.md` (from the earlier branch) still lists "التقديم" for incoming. I left it unchanged because this request was limited to `factsd.ts`.

**Checks:**
- `npx tsc --noEmit`: exit 0.
- `npm run lint`: exit 0, with 0 problems.
- `npm run build`: exit 0.

**Diff:**
```diff
diff --git a/app/_lib/org/configs/factsd.ts b/app/_lib/org/configs/factsd.ts
index 64e1129..1d65d14 100644
--- a/app/_lib/org/configs/factsd.ts
+++ b/app/_lib/org/configs/factsd.ts
@@ -475,15 +475,16 @@ export const factsdWorkspaceConfig: WorkspaceConfig = {
     oneDrive: {
       enabled: true,
       rootFolderName: "dashboard test",
-      // Arabic board stage names (app/_lib/i18n/ar.ts), prefixed "1 "…"7 " so OneDrive sorts them in board order.
+      // OneDrive stage folder names only (no number prefix). Board labels in the UI are separate
+      // (app/_lib/i18n/ar.ts) and unchanged — e.g. the board says "التقديم", the folder is "تقديم".
       stageFolderMap: {
-        incoming: "1 التقديم",
-        raw: "2 مواد خام",
-        first_edit: "3 تحرير أول",
-        second_edit: "4 تحرير ثاني",
-        in_review: "5 تصحيح",
-        reviewed: "6 مصحح",
-        designed: "7 مصمم",
+        incoming: "تقديم",
+        raw: "مواد خام",
+        first_edit: "تحرير أول",
+        second_edit: "تحرير ثاني",
+        in_review: "تصحيح",
+        reviewed: "مصحح",
+        designed: "مصمم",
       },
       manualExportFolderName: "Exports",
     },
```

## Merge (you run these)
```
git fetch origin
git checkout main
git pull --ff-only origin main
git merge --no-ff origin/fix/email-title-and-folder-move
git push origin main
```

## Full diff
```diff
diff --git a/app/_components/dashboard/NotificationBell.tsx b/app/_components/dashboard/NotificationBell.tsx
index 837802d..3ab6776 100644
--- a/app/_components/dashboard/NotificationBell.tsx
+++ b/app/_components/dashboard/NotificationBell.tsx
@@ -10,6 +10,7 @@ import { getFirebaseAuth } from "@/app/_lib/firebase/auth";
 import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
 import { referenceFromId } from "@/app/_lib/caseWorkspaceModel";
 import { formatNumber } from "@/app/_lib/i18n/format";
+import { sanitizeNotificationTitle } from "@/app/_lib/notificationText";
 
 /**
  * Fill a `{key}` template with React nodes. Used so case IDs and names can be wrapped in <bdi>
@@ -29,6 +30,8 @@ export type NotificationItem = {
   type: NotificationType;
   caseId: string;
   caseRef: string;
+  /** Story title written by the server (already sanitised); absent on older items. */
+  caseTitle?: string;
   message: string;
   actorName: string | null;
   read: boolean;
@@ -82,7 +85,13 @@ export function NotificationList({
           const timeLine = timeRaw ? timeRaw.replace(/\d+/g, (d) => formatNumber(Number(d), locale)) : null;
           const itemClass = `notif-item${n.read ? "" : " notif-item--unread"}`;
           const ref = n.caseRef || (n.caseId ? referenceFromId(n.caseId) : "");
-          const idNode = (
+          // Story title when known; otherwise the case reference, as before.
+          const caseTitle = sanitizeNotificationTitle(n.caseTitle);
+          const titleNode = caseTitle ? (
+            <bdi dir="auto" className="notif-title">
+              {caseTitle}
+            </bdi>
+          ) : (
             <bdi dir="ltr" className="notif-id">
               {ref}
             </bdi>
@@ -109,9 +118,9 @@ export function NotificationList({
 
           const text =
             n.type === "assigned"
-              ? renderTemplate(ui.bellAssigned, { id: idNode })
+              ? renderTemplate(ui.bellAssigned, { title: titleNode })
               : n.type === "designed"
-                ? renderTemplate(ui.bellDesigned, { id: idNode })
+                ? renderTemplate(ui.bellDesigned, { title: titleNode })
                 : null;
           const body = (
             <>
@@ -185,6 +194,7 @@ export function NotificationBell() {
               type: data.type as NotificationType,
               caseId: typeof data.caseId === "string" ? data.caseId : "",
               caseRef: typeof data.caseRef === "string" ? data.caseRef : "",
+              ...(typeof data.caseTitle === "string" ? { caseTitle: data.caseTitle } : {}),
               message: typeof data.message === "string" ? data.message : "",
               actorName: typeof data.actorName === "string" ? data.actorName : null,
               read: data.read === true,
diff --git a/app/_lib/i18n/ar.ts b/app/_lib/i18n/ar.ts
index 3730292..2678970 100644
--- a/app/_lib/i18n/ar.ts
+++ b/app/_lib/i18n/ar.ts
@@ -326,8 +326,8 @@ export const deskUiAr: WorkspaceDeskUiLabels = {
   accountMenuAria: "قائمة الحساب",
   signOut: "تسجيل الخروج",
 
-  bellAssigned: "أُسندت إليك المادة {id}",
-  bellDesigned: "اكتمل تصميم المادة {id}",
+  bellAssigned: "أُسندت إليك المادة: {title}",
+  bellDesigned: "اكتمل تصميم المادة: {title}",
   bellNewSubmission: "وصلت مادة جديدة إلى المكتب",
 
   checkingAccess: "جارٍ التحقق من صلاحيتك…",
@@ -682,11 +682,11 @@ export const arLabels: Partial<OrgLabels> = {
     emptyState: "لا توجد إشعارات بعد",
     markAllRead: "تعليم الكل كمقروء",
     assignedTitle: "تم إسناد مادة",
-    assignedBody: "تم تعيينك على المادة {ref}.",
+    assignedBody: "أُسندت إليك المادة: {title}",
     designedTitle: "اكتمل تصميم مادة",
-    designedBody: "المادة {ref} جاهزة للنشر.",
-    emailSubjectAssigned: "تم تعيينك على المادة {ref}",
-    emailSubjectDesigned: "المادة {ref} جاهزة للنشر",
+    designedBody: "اكتمل تصميم المادة: {title}",
+    emailSubjectAssigned: "أُسندت إليك المادة: {title}",
+    emailSubjectDesigned: "اكتمل تصميم المادة: {title}",
     emailViewCase: "عرض المادة",
     emailFooter: "Secure Desk — غرفة أخبار Sudan Facts",
     byActor: "بواسطة:",
diff --git a/app/_lib/i18n/deskUi.en.ts b/app/_lib/i18n/deskUi.en.ts
index 53d1950..8ad0ccd 100644
--- a/app/_lib/i18n/deskUi.en.ts
+++ b/app/_lib/i18n/deskUi.en.ts
@@ -23,8 +23,8 @@ export const deskUiEn = {
   signOut: "Sign out",
 
   // ── Bell (rendered at display time from notification type + data) ────────────
-  bellAssigned: "You were assigned {id}",
-  bellDesigned: "{id} is designed",
+  bellAssigned: "Assigned to you: {title}",
+  bellDesigned: "Designed: {title}",
   bellNewSubmission: "A new story arrived at the desk",
 
   // ── Auth gate ────────────────────────────────────────────────────────────────
diff --git a/app/_lib/items/getSubmissionDisplay.ts b/app/_lib/items/getSubmissionDisplay.ts
index 63b0d6f..3e27dba 100644
--- a/app/_lib/items/getSubmissionDisplay.ts
+++ b/app/_lib/items/getSubmissionDisplay.ts
@@ -93,6 +93,15 @@ function pickBody(submission: WorkspaceCase, filing?: DecryptedFilingReadout): s
 /**
  * Title for exports / filenames when the dashboard resolver would otherwise surface a generic placeholder.
  */
+/**
+ * The real story title (decrypted payload title, else the doc title), or null when only a
+ * generic placeholder ("New incoming report", empty, …) is available. Used for notifications.
+ */
+export function getRealSubmissionTitle(display: SubmissionDisplay): string | null {
+  const t = clean(display.displayTitle);
+  return t && !isPlaceholderTitle(t) ? t : null;
+}
+
 export function getSubmissionExportTitle(display: SubmissionDisplay): string {
   if (!isPlaceholderTitle(display.displayTitle)) return display.displayTitle;
   const ref = clean(display.displayRef);
diff --git a/app/_lib/org/configs/demoNgo.ts b/app/_lib/org/configs/demoNgo.ts
index 8f8ad15..eb4ea10 100644
--- a/app/_lib/org/configs/demoNgo.ts
+++ b/app/_lib/org/configs/demoNgo.ts
@@ -423,11 +423,11 @@ export const demoNgoWorkspaceConfig: WorkspaceConfig = {
     emptyState: "No notifications yet",
     markAllRead: "Mark all read",
     assignedTitle: "Case assigned",
-    assignedBody: "You have been assigned to case {ref}.",
+    assignedBody: "Assigned to you: {title}",
     designedTitle: "Case ready to publish",
-    designedBody: "Case {ref} is ready to publish.",
-    emailSubjectAssigned: "Assigned to case {ref}",
-    emailSubjectDesigned: "Case {ref} ready to publish",
+    designedBody: "Designed: {title}",
+    emailSubjectAssigned: "Assigned to you: {title}",
+    emailSubjectDesigned: "Designed: {title}",
     emailViewCase: "View case",
     emailFooter: "Secure Desk workspace",
     byActor: "By:",
diff --git a/app/_lib/org/configs/factsd.ts b/app/_lib/org/configs/factsd.ts
index 5f74317..64e1129 100644
--- a/app/_lib/org/configs/factsd.ts
+++ b/app/_lib/org/configs/factsd.ts
@@ -506,11 +506,11 @@ export const factsdWorkspaceConfig: WorkspaceConfig = {
     emptyState: "No notifications yet",
     markAllRead: "Mark all read",
     assignedTitle: "Case assigned",
-    assignedBody: "You have been assigned to case {ref}.",
+    assignedBody: "Assigned to you: {title}",
     designedTitle: "Case ready to publish",
-    designedBody: "Case {ref} is ready to publish.",
-    emailSubjectAssigned: "Assigned to case {ref}",
-    emailSubjectDesigned: "Case {ref} ready to publish",
+    designedBody: "Designed: {title}",
+    emailSubjectAssigned: "Assigned to you: {title}",
+    emailSubjectDesigned: "Designed: {title}",
     emailViewCase: "View case",
     emailFooter: "Secure Desk — Sudan Facts newsroom",
     byActor: "By:",
diff --git a/app/_lib/org/types.ts b/app/_lib/org/types.ts
index 727407f..0c734b5 100644
--- a/app/_lib/org/types.ts
+++ b/app/_lib/org/types.ts
@@ -401,15 +401,15 @@ export type WorkspaceNotificationLabels = {
   markAllRead: string;
   /** In-app title for assignment notification. */
   assignedTitle: string;
-  /** In-app body. Use {ref} as placeholder — replaced at write time. */
+  /** Bell fallback text + email body. {title} = story title, or the case reference when unknown. */
   assignedBody: string;
   /** In-app title for designed-stage notification. */
   designedTitle: string;
-  /** In-app body. Use {ref} as placeholder — replaced at write time. */
+  /** Bell fallback text + email body. {title} = story title, or the case reference when unknown. */
   designedBody: string;
-  /** Email subject for assignment. Use {ref} as placeholder. */
+  /** Email subject for assignment. {title} as above; the subject is capped at 70 characters. */
   emailSubjectAssigned: string;
-  /** Email subject for designed stage. Use {ref} as placeholder. */
+  /** Email subject for designed stage. {title} as above; the subject is capped at 70 characters. */
   emailSubjectDesigned: string;
   /** CTA label in email body. */
   emailViewCase: string;
diff --git a/app/_lib/server/notifications.ts b/app/_lib/server/notifications.ts
index 8622151..0203c55 100644
--- a/app/_lib/server/notifications.ts
+++ b/app/_lib/server/notifications.ts
@@ -2,7 +2,13 @@ import "server-only";
 
 import { FieldValue } from "firebase-admin/firestore";
 import { getAdminAuth, getAdminFirestore, getAdminProjectId } from "@/app/_lib/server/firebaseAdmin";
-import { buildEmailHtml, interpolateVars, sendEmail } from "@/app/_lib/server/sendEmail";
+import { buildEmailHtml, sendEmail } from "@/app/_lib/server/sendEmail";
+import {
+  fillTemplateHtml,
+  fillTemplateText,
+  sanitizeNotificationTitle,
+  truncateWithEllipsis,
+} from "@/app/_lib/notificationText";
 import { applyLocaleToLabels } from "@/app/_lib/i18n/applyLocaleToLabels";
 import { getOrgLabels } from "@/app/_lib/org/getOrgLabels";
 import {
@@ -20,6 +26,8 @@ export type NotificationRecord = {
   type: NotificationType;
   caseId: string;
   caseRef: string;
+  /** Sanitised story title; absent when unknown (the bell then shows caseRef). */
+  caseTitle?: string;
   message: string;
   actorName: string | null;
   read: boolean;
@@ -48,6 +56,18 @@ function rolesThatCanTargetStatus(status: CaseStatus): WorkspaceRole[] {
   );
 }
 
+/** Email subjects are capped at this many characters (code points), with "…". */
+const SUBJECT_MAX_LEN = 70;
+
+/**
+ * Text for the {title} slot: the sanitised story title, else the case reference (as before).
+ * The title is never logged.
+ */
+function titleVars(caseRef: string, caseTitle: string | null | undefined) {
+  const title = sanitizeNotificationTitle(caseTitle);
+  return { title: title ?? caseRef, ref: caseRef, storedTitle: title };
+}
+
 const BELL_PATH_PATTERN = "notifications/{uid}/items";
 
 /** Never let an address slip into logs via a provider error message. */
@@ -208,7 +228,8 @@ async function fetchUserEmail(uid: string): Promise<string | null> {
 export async function notifyAssignment(opts: {
   caseId: string;
   caseRef: string;
-  caseTitle?: string;
+  /** Story title resolved server-side (resolveCaseTitleServer); null/undefined ⇒ caseRef is shown. */
+  caseTitle?: string | null;
   assigneeUid: string;
   /** Already-resolved email from the calling route — skips a second Firestore + Auth lookup. */
   assigneeEmail?: string | null;
@@ -218,9 +239,9 @@ export async function notifyAssignment(opts: {
 }): Promise<void> {
   const { caseId, caseRef, assigneeUid, assigneeEmail, actorUid } = opts;
   const nl = getNotificationLabels();
-  const vars = { ref: caseRef };
+  const { storedTitle, ...vars } = titleVars(caseRef, opts.caseTitle);
 
-  const message = interpolateVars(nl.assignedBody, vars);
+  const message = fillTemplateText(nl.assignedBody, vars);
   const actorName = await resolveActorName(actorUid);
 
   // In-app bell and email are independent: a failed bell write no longer suppresses the email,
@@ -229,6 +250,7 @@ export async function notifyAssignment(opts: {
     type: "assigned",
     caseId,
     caseRef,
+    ...(storedTitle ? { caseTitle: storedTitle } : {}),
     message,
     actorName,
   });
@@ -241,11 +263,11 @@ export async function notifyAssignment(opts: {
     email
       ? {
           to: email,
-          subject: interpolateVars(nl.emailSubjectAssigned, vars),
-          text: `${nl.assignedTitle}\n\n${message}\n\n${ctaUrl}\n\n${nl.emailFooter}`,
+          subject: truncateWithEllipsis(fillTemplateText(nl.emailSubjectAssigned, vars), SUBJECT_MAX_LEN),
+          text: `${nl.assignedTitle}\n\n${fillTemplateText(nl.assignedBody, vars, { isolate: true })}\n\n${ctaUrl}\n\n${nl.emailFooter}`,
           html: buildEmailHtml({
             title: nl.assignedTitle,
-            body: message,
+            bodyHtml: fillTemplateHtml(nl.assignedBody, vars),
             ctaLabel: nl.emailViewCase,
             ctaUrl,
             footer: nl.emailFooter,
@@ -266,14 +288,15 @@ export async function notifyAssignment(opts: {
 export async function notifyStageDesigned(opts: {
   caseId: string;
   caseRef: string;
-  caseTitle?: string;
+  /** Story title resolved server-side (resolveCaseTitleServer); null/undefined ⇒ caseRef is shown. */
+  caseTitle?: string | null;
   actorUid: string;
   /** Accepted for call-site compatibility; no longer used (actor shown by name only). */
   actorEmail?: string | null;
 }): Promise<void> {
   const { caseId, caseRef, actorUid } = opts;
   const nl = getNotificationLabels();
-  const vars = { ref: caseRef };
+  const { storedTitle, ...vars } = titleVars(caseRef, opts.caseTitle);
 
   const eligibleRoles = new Set(rolesThatCanTargetStatus("designed"));
   const allUsers = await fetchAllActiveUsers();
@@ -288,13 +311,14 @@ export async function notifyStageDesigned(opts: {
     `[notifications] designed recipients=${recipients.length} withEmail=${recipients.filter((u) => u.email).length}`,
   );
 
-  const message = interpolateVars(nl.designedBody, vars);
-  const subject = interpolateVars(nl.emailSubjectDesigned, vars);
+  const message = fillTemplateText(nl.designedBody, vars);
+  const subject = truncateWithEllipsis(fillTemplateText(nl.emailSubjectDesigned, vars), SUBJECT_MAX_LEN);
+  const textBody = fillTemplateText(nl.designedBody, vars, { isolate: true });
   const actorName = await resolveActorName(actorUid);
   const ctaUrl = `${DASHBOARD_URL}/dashboard`;
   const html = buildEmailHtml({
     title: nl.designedTitle,
-    body: message,
+    bodyHtml: fillTemplateHtml(nl.designedBody, vars),
     ctaLabel: nl.emailViewCase,
     ctaUrl,
     footer: nl.emailFooter,
@@ -308,6 +332,7 @@ export async function notifyStageDesigned(opts: {
         type: "designed",
         caseId,
         caseRef,
+        ...(storedTitle ? { caseTitle: storedTitle } : {}),
         message,
         actorName,
       });
@@ -317,7 +342,7 @@ export async function notifyStageDesigned(opts: {
           ? {
               to: u.email,
               subject,
-              text: `${nl.designedTitle}\n\n${message}\n\n${ctaUrl}\n\n${nl.emailFooter}`,
+              text: `${nl.designedTitle}\n\n${textBody}\n\n${ctaUrl}\n\n${nl.emailFooter}`,
               html,
             }
           : null,
diff --git a/app/_lib/server/sendEmail.ts b/app/_lib/server/sendEmail.ts
index 1ab4714..046e08c 100644
--- a/app/_lib/server/sendEmail.ts
+++ b/app/_lib/server/sendEmail.ts
@@ -1,6 +1,7 @@
 import "server-only";
 
 import { Resend } from "resend";
+import { escapeHtml } from "@/app/_lib/notificationText";
 
 const SENDER = "notifications@desk.blueteamafrica.com";
 
@@ -62,17 +63,24 @@ export function interpolateVars(template: string, vars: Record<string, string>):
 /**
  * Builds a plain functional HTML email.
  * dir/lang used for Arabic RTL support.
+ * `title`, `ctaLabel`, `ctaUrl` and `footer` are HTML-escaped here. `bodyHtml` must already be
+ * safe HTML (build it with fillTemplateHtml, which escapes the template and every value).
  */
 export function buildEmailHtml(opts: {
   title: string;
-  body: string;
+  bodyHtml: string;
   ctaLabel: string;
   ctaUrl: string;
   footer: string;
   dir?: "ltr" | "rtl";
   lang?: string;
 }): string {
-  const { title, body, ctaLabel, ctaUrl, footer, dir = "ltr", lang = "en" } = opts;
+  const { dir = "ltr", lang = "en" } = opts;
+  const title = escapeHtml(opts.title);
+  const body = opts.bodyHtml;
+  const ctaLabel = escapeHtml(opts.ctaLabel);
+  const ctaUrl = escapeHtml(opts.ctaUrl);
+  const footer = escapeHtml(opts.footer);
   const align = dir === "rtl" ? "right" : "left";
 
   return `<!DOCTYPE html>
diff --git a/app/_lib/server/submissionOneDriveSyncServer.ts b/app/_lib/server/submissionOneDriveSyncServer.ts
index 3e884e3..ecbf4d2 100644
--- a/app/_lib/server/submissionOneDriveSyncServer.ts
+++ b/app/_lib/server/submissionOneDriveSyncServer.ts
@@ -18,9 +18,14 @@ import { loadWorkspaceCaseForSubmission } from "@/app/_lib/server/submissionCase
 import { getSupabaseAdmin } from "@/app/_lib/server/supabaseAdmin";
 import { getValidWorkspaceAccessToken } from "@/app/_lib/server/workspaceOneDriveToken";
 import {
-  type GraphFileItem,
+  type DriveItemDetails,
+  graphCreateChildFolder,
   graphEnsureFolder,
-  graphUploadFile,
+  graphGetItemDetailsById,
+  graphGetItemDetailsByPath,
+  graphMoveItemToParent,
+  graphUploadFileToFolder,
+  oneDriveErrorType,
 } from "@/app/_lib/server/workspaceOneDriveGraph";
 
 // ─── Workspace locale for DOCX generation ───────────────────────────────────
@@ -29,6 +34,22 @@ import {
 const WORKSPACE_DOCX_LOCALE = (getWorkspaceConfig().locale || "en") as "en" | "ar";
 
 // ─── Helpers ────────────────────────────────────────────────────────────────
+//
+// Layout in OneDrive (one folder per case, always inside its current stage folder):
+//
+//   <root>/<stage>/<case folder>/
+//     <Title>.docx        ← metadata summary, regenerated on moves and refreshes
+//     <attachment files>  ← every reporter attachment, uploaded once when the folder is created
+//
+// The case folder's driveItem ID is stored on the submission as `onedriveItemId`, its name as
+// `onedriveFilename`, the DOCX name as `onedriveDocxFilename`. A stage move is ONE Graph PATCH of
+// the folder's parentReference, so everything inside moves with it.
+
+const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
+
+/** Firestore field holding a short-lived "creating the case folder" claim (epoch ms). */
+const FOLDER_LOCK_FIELD = "onedriveFolderLockUntil";
+const FOLDER_LOCK_MS = 90_000;
 
 /** True when the workspace OneDrive integration is configured and enabled. */
 function isOneDriveEnabled(): boolean {
@@ -36,50 +57,43 @@ function isOneDriveEnabled(): boolean {
   return cfg.exportProvider === "oneDrive" || (cfg.oneDrive?.enabled === true);
 }
 
-/**
- * Build the drive-relative folder path for a given stage: "<root>/<stage>".
- * Root and stage names come only from integrations.oneDrive in the workspace config,
- * regardless of exportProvider (exportProvider controls the UI export adapter; this
- * sync runs independently).
- */
-function buildStageFolderPath(status: CaseStatus): string {
-  return oneDriveStageFolderPath(status);
+/** Every stage that has a folder, in workflow order. */
+function allStages(): CaseStatus[] {
+  const map = getWorkspaceConfig().integrations.oneDrive?.stageFolderMap ?? {};
+  return Object.keys(map) as CaseStatus[];
 }
 
-/**
- * Build the drive path for a submission's subfolder: "<root>/<stage>/<case folder>".
- *
- * All files for a submission (DOCX + attachments) live inside this subfolder.
- * Moving a stage = moving this subfolder, which carries all contents with it.
- */
-function buildSubmissionFolderPath(status: CaseStatus, folderName: string): string {
-  const safeName = oneDrivePathSegment(folderName, { maxLen: 60, fallback: "case" });
-  return `${buildStageFolderPath(status)}/${safeName}`;
+function uniqueStages(list: Array<CaseStatus | null | undefined>): CaseStatus[] {
+  return [...new Set(list.filter((s): s is CaseStatus => !!s))];
+}
+
+function decryptFiling(workspaceCase: WorkspaceCase): ReturnType<typeof extractDecryptedFiling> | undefined {
+  const enc = workspaceCase.encryptedPayload?.trim();
+  if (!enc) return undefined;
+  try {
+    return extractDecryptedFiling(decryptEncryptedPayloadFieldToJson(enc));
+  } catch {
+    return undefined;
+  }
 }
 
 /**
- * Derive the OneDrive subfolder name for a submission.
+ * Derive the OneDrive case folder name for a submission.
  *
  * Priority:
  *  1. Decrypted report title (server-side decrypt, most descriptive)
  *  2. Case reference code (always available without decryption)
  *  3. `case-{last6chars}` fallback
  */
-async function buildFolderName(
+function buildFolderName(
   submissionId: string,
   display: ReturnType<typeof getSubmissionDisplay>,
-  encryptedPayload?: string | null,
-): Promise<string> {
-  if (encryptedPayload?.trim()) {
-    try {
-      const json = decryptEncryptedPayloadFieldToJson(encryptedPayload);
-      const filing = extractDecryptedFiling(json);
-      const title = filing?.title?.trim();
-      if (title) return oneDrivePathSegment(title, { maxLen: 60, fallback: "case" });
-    } catch { /* fall through to ref fallback */ }
-  }
+  decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined,
+): string {
+  const title = decryptedFiling?.title?.trim();
+  if (title) return oneDrivePathSegment(title, { maxLen: 60, fallback: "case" });
   const ref = display.displayRef?.trim();
-  return ref && ref.length > 0 ? ref : `case-${submissionId.slice(-6)}`;
+  return ref && ref.length > 0 ? oneDrivePathSegment(ref, { maxLen: 60, fallback: "case" }) : `case-${submissionId.slice(-6)}`;
 }
 
 /**
@@ -98,183 +112,273 @@ async function downloadAttachmentFromSupabase(storagePath: string): Promise<Uint
   }
 }
 
+function attachmentsFor(
+  workspaceCase: WorkspaceCase,
+  decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined,
+): SubmissionAttachment[] {
+  // Prefer decrypted filing attachments (most complete); fall back to Firestore-level.
+  return (decryptedFiling?.attachments?.length ?? 0) > 0
+    ? (decryptedFiling?.attachments ?? [])
+    : (workspaceCase.attachments ?? []);
+}
+
 /**
- * Upload all attachments for a submission into an existing OneDrive subfolder.
+ * Upload ALL attachments into the case folder (addressed by folder ID).
  * Skips attachments that fail to download or have no storagePath.
  * Returns the count of successfully uploaded attachments.
  */
-async function uploadAttachmentsToFolder(args: {
+async function uploadAttachmentsIntoFolder(args: {
   accessToken: string;
-  folderPath: string;
+  folderId: string;
   attachments: SubmissionAttachment[];
 }): Promise<number> {
   let uploaded = 0;
   for (const att of args.attachments) {
     if (!att.storagePath?.trim()) continue;
-    // Use original filename; sanitize for OneDrive path safety only.
-    const safeName = oneDrivePathSegment(att.name || att.id || "attachment", { maxLen: 120, fallback: "attachment" });
-    const filePath = `${args.folderPath}/${safeName}`;
+    // Original filename; sanitised for OneDrive only.
+    const filename = oneDrivePathSegment(att.name || att.id || "attachment", { maxLen: 120, fallback: "attachment" });
     const bytes = await downloadAttachmentFromSupabase(att.storagePath);
     if (!bytes) continue; // download failed — skip silently
     try {
-      await graphUploadFile({
+      await graphUploadFileToFolder({
         accessToken: args.accessToken,
-        drivePath: filePath,
+        folderId: args.folderId,
+        filename,
         bytes,
         mimeType: att.mimeType ?? "application/octet-stream",
       });
       uploaded++;
     } catch {
-      // Individual attachment upload failure must not block the rest.
+      /* skip this file; the rest still upload */
     }
   }
   return uploaded;
 }
 
 /**
- * Create a fresh stage subfolder for a submission and populate it with:
- * 1. A fresh metadata DOCX reflecting currentStatus
- * 2. The reporter's DOCX attachment (if one exists in the payload or attachments)
- *
- * Returns the created folder's OneDrive item or null on failure.
+ * (Re)generate the metadata DOCX and write it into the case folder, by folder ID.
+ * Always the same filename (stored `onedriveDocxFilename` when present), so it is overwritten in
+ * place and never duplicated. Returns the filename used.
  */
-async function createStageFolder(args: {
+async function writeCaseDocx(args: {
   accessToken: string;
-  submissionId: string;
+  folderId: string;
   workspaceCase: WorkspaceCase;
   decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
-  currentStatus: CaseStatus;
-  folderName: string;
-  actor: { uid: string; role: string };
-  actionLabel: string;
-}): Promise<{ folder: GraphFileItem; docxFilename: string } | null> {
-  const { accessToken, submissionId, workspaceCase, decryptedFiling, currentStatus, folderName, actor, actionLabel } = args;
-
-  const folderPath = buildSubmissionFolderPath(currentStatus, folderName);
-  const folder = await graphEnsureFolder({ accessToken, folderPath });
-
-  const display = getSubmissionDisplay({ submission: { ...workspaceCase, status: currentStatus }, decryptedFiling });
-  const item = mapSubmissionToItem({ submission: { ...workspaceCase, status: currentStatus }, decryptedFiling });
-
-  // Upload metadata DOCX
-  const docxFilename = workspaceCase.onedriveDocxFilename
-    || buildExportDocxFilename(display)
-    || asciiFallbackExportFilename(display);
-
+  status: CaseStatus;
+  lastChangedBy?: { uid: string; role: string; action: string };
+}): Promise<string> {
+  const submission = { ...args.workspaceCase, status: args.status };
+  const display = getSubmissionDisplay({ submission, decryptedFiling: args.decryptedFiling });
+  const item = mapSubmissionToItem({ submission, decryptedFiling: args.decryptedFiling });
+  const docxFilename =
+    args.workspaceCase.onedriveDocxFilename ||
+    buildExportDocxFilename(display) ||
+    asciiFallbackExportFilename(display);
   const buffer = await buildSubmissionDocxBuffer({
-    submission: { ...workspaceCase, status: currentStatus },
+    submission,
     display,
     item,
     generatedAtIso: new Date().toISOString(),
     locale: WORKSPACE_DOCX_LOCALE,
-    lastChangedBy: { uid: actor.uid, role: actor.role, action: actionLabel },
+    ...(args.lastChangedBy ? { lastChangedBy: args.lastChangedBy } : {}),
   });
-
-  await graphUploadFile({
-    accessToken,
-    drivePath: `${folderPath}/${docxFilename}`,
+  await graphUploadFileToFolder({
+    accessToken: args.accessToken,
+    folderId: args.folderId,
+    filename: docxFilename,
     bytes: new Uint8Array(buffer),
-    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
+    mimeType: DOCX_MIME,
   });
+  return docxFilename;
+}
 
-  // Upload DOCX attachments only — PDFs and other files stay in the incoming/ folder.
-  const allAttachments = (decryptedFiling?.attachments?.length ?? 0) > 0
-    ? (decryptedFiling?.attachments ?? [])
-    : (workspaceCase.attachments ?? []);
-
-  const docxAttachments = allAttachments.filter(
-    (a) =>
-      a.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
-      a.name?.toLowerCase().endsWith(".docx"),
-  );
+/** ID of the stage folder "<root>/<stage>", created when missing. */
+async function stageFolderId(accessToken: string, status: CaseStatus): Promise<string> {
+  const folder = await graphEnsureFolder({ accessToken, folderPath: oneDriveStageFolderPath(status) });
+  return folder.id;
+}
 
-  if (docxAttachments.length > 0) {
-    await uploadAttachmentsToFolder({
+/**
+ * Find the existing case folder:
+ *  1. by the stored driveItem ID (works even if someone renamed or moved it);
+ *  2. else by its expected path — the stored folder name inside each stage folder, the most
+ *     likely stages first.
+ * Returns null only when it really isn't there (deleted, or never created). Transient Graph
+ * errors throw instead, so they never cause a duplicate folder.
+ */
+async function findCaseFolder(
+  accessToken: string,
+  workspaceCase: WorkspaceCase,
+  likelyStages: CaseStatus[],
+): Promise<DriveItemDetails | null> {
+  if (workspaceCase.onedriveItemId) {
+    const byId = await graphGetItemDetailsById({ accessToken, itemId: workspaceCase.onedriveItemId });
+    if (byId?.isFolder) return byId;
+  }
+  const name = workspaceCase.onedriveFilename?.trim();
+  // Legacy exports stored a bare .docx (no case folder) — nothing to find by path.
+  if (!name || name.toLowerCase().endsWith(".docx")) return null;
+  const segment = oneDrivePathSegment(name, { maxLen: 60, fallback: "case" });
+  for (const stage of uniqueStages([...likelyStages, ...allStages()])) {
+    const hit = await graphGetItemDetailsByPath({
       accessToken,
-      folderPath,
-      attachments: docxAttachments,
+      drivePath: `${oneDriveStageFolderPath(stage)}/${segment}`,
     });
+    if (hit?.isFolder) return hit;
   }
+  return null;
+}
 
-  // Suppress unused variable warning — submissionId reserved for future logging.
-  void submissionId;
+/** Claims the right to create this case's folder (Firestore transaction). */
+async function claimFolderCreation(submissionId: string): Promise<boolean> {
+  const db = getAdminFirestore();
+  const ref = db.collection("submissions").doc(submissionId);
+  return db.runTransaction(async (tx) => {
+    const snap = await tx.get(ref);
+    const until = snap.get(FOLDER_LOCK_FIELD);
+    if (typeof until === "number" && until > Date.now()) return false;
+    tx.update(ref, { [FOLDER_LOCK_FIELD]: Date.now() + FOLDER_LOCK_MS });
+    return true;
+  });
+}
 
-  return { folder, docxFilename };
+async function releaseFolderClaim(submissionId: string): Promise<void> {
+  try {
+    await getAdminFirestore()
+      .collection("submissions")
+      .doc(submissionId)
+      .update({ [FOLDER_LOCK_FIELD]: FieldValue.delete() });
+  } catch {
+    /* lock expires on its own */
+  }
 }
 
-/** Build the full drive path for a file: folderPath/filename */
-function buildFileDrivePath(status: CaseStatus, filename: string): string {
-  return `${buildStageFolderPath(status)}/${filename}`;
+class CaseFolderBusyError extends Error {
+  constructor() {
+    super("Another request is creating this case's OneDrive folder. Try again in a moment.");
+    this.name = "CaseFolderBusyError";
+  }
 }
 
 /**
- * Regenerate and re-upload the metadata DOCX inside an existing submission subfolder.
- *
- * Called after every move (dashboard→OneDrive direction) and after every
- * stage change detected by pull-sync (OneDrive→dashboard direction) so the
- * DOCX always reflects current submission data.
- *
- * Non-fatal: any failure is swallowed so it never blocks the move/sync.
- * Only applies to subfolder-style exports (folderName without .docx extension).
+ * Returns the case's ONE folder, creating it (with the DOCX and every attachment) only when it
+ * cannot be found. Creation is guarded by a Firestore claim so two concurrent requests never
+ * create two folders: the loser waits for the winner's folder ID and uses that.
+ * New folders go into the stage the case is in NOW (re-read from Firestore).
  */
-async function refreshDocxInFolder(args: {
+async function ensureCaseFolder(args: {
   accessToken: string;
   submissionId: string;
-  status: CaseStatus;
-  folderName: string;
-  lastChangedBy?: { uid: string; role: string; action: string };
-}): Promise<void> {
-  // Legacy DOCX-style exports (onedriveFilename ends with .docx) have no subfolder.
-  if (args.folderName.toLowerCase().endsWith(".docx")) return;
-
-  const workspaceCase = await loadWorkspaceCaseForSubmission(args.submissionId);
-  if (!workspaceCase) return;
-
-  let decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
-  const enc = workspaceCase.encryptedPayload?.trim();
-  if (enc) {
-    try {
-      const json = decryptEncryptedPayloadFieldToJson(enc);
-      decryptedFiling = extractDecryptedFiling(json);
-    } catch { /* skip */ }
+  likelyStages: CaseStatus[];
+}): Promise<{ folder: DriveItemDetails; created: boolean }> {
+  const { accessToken, submissionId } = args;
+  const initial = await loadWorkspaceCaseForSubmission(submissionId);
+  if (!initial) throw new Error("Submission not found.");
+
+  const found = await findCaseFolder(accessToken, initial, args.likelyStages);
+  if (found) return { folder: found, created: false };
+
+  if (!(await claimFolderCreation(submissionId))) {
+    // Someone else is creating it: wait for their folder ID (up to ~12 s).
+    for (let i = 0; i < 8; i++) {
+      await new Promise((r) => setTimeout(r, 1500));
+      const latest = await loadWorkspaceCaseForSubmission(submissionId);
+      if (latest?.onedriveItemId && latest.onedriveItemId !== initial.onedriveItemId) {
+        const theirs = await findCaseFolder(accessToken, latest, args.likelyStages);
+        if (theirs) return { folder: theirs, created: false };
+      }
+    }
+    throw new CaseFolderBusyError();
   }
 
-  // Override status with the caller-supplied currentStatus so the DOCX reflects
-  // the new stage, not the stale Firestore value at the time of this call.
-  const caseWithCurrentStatus = { ...workspaceCase, status: args.status };
-  const display = getSubmissionDisplay({ submission: caseWithCurrentStatus, decryptedFiling });
-  const item = mapSubmissionToItem({ submission: caseWithCurrentStatus, decryptedFiling });
-
-  // Use the stored DOCX filename so we always overwrite the same file.
-  // Recomputing with buildExportDocxFilename would produce a different name if
-  // the title or date changed, creating a second file instead of updating the first.
-  const docxFilename =
-    workspaceCase.onedriveDocxFilename ||
-    buildExportDocxFilename(display) ||
-    asciiFallbackExportFilename(display);
+  try {
+    // Re-read under the claim: a concurrent request may have finished just before we claimed.
+    const wc = (await loadWorkspaceCaseForSubmission(submissionId)) ?? initial;
+    if (wc.onedriveItemId !== initial.onedriveItemId) {
+      const theirs = await findCaseFolder(accessToken, wc, args.likelyStages);
+      if (theirs) {
+        await releaseFolderClaim(submissionId);
+        return { folder: theirs, created: false };
+      }
+    }
 
-  const folderPath = buildSubmissionFolderPath(args.status, args.folderName);
+    const decryptedFiling = decryptFiling(wc);
+    const display = getSubmissionDisplay({ submission: wc, decryptedFiling });
+    const parentId = await stageFolderId(accessToken, wc.status);
+    // conflictBehavior "rename": a same-named folder (another case with the same title) is never
+    // reused or overwritten — this case gets "name 1".
+    const folder = await graphCreateChildFolder({
+      accessToken,
+      parentId,
+      name: buildFolderName(submissionId, display, decryptedFiling),
+    });
+    const docxFilename = await writeCaseDocx({
+      accessToken,
+      folderId: folder.id,
+      workspaceCase: { ...wc, onedriveDocxFilename: null },
+      decryptedFiling,
+      status: wc.status,
+    });
+    await uploadAttachmentsIntoFolder({
+      accessToken,
+      folderId: folder.id,
+      attachments: attachmentsFor(wc, decryptedFiling),
+    });
 
-  const buffer = await buildSubmissionDocxBuffer({
-    submission: caseWithCurrentStatus,
-    display,
-    item,
-    generatedAtIso: new Date().toISOString(),
-    locale: WORKSPACE_DOCX_LOCALE,
-    lastChangedBy: args.lastChangedBy,
-  });
+    await getAdminFirestore()
+      .collection("submissions")
+      .doc(submissionId)
+      .update({
+        onedriveItemId: folder.id,
+        onedriveWebUrl: folder.webUrl ?? null,
+        onedriveFilename: folder.name,
+        onedriveDocxFilename: docxFilename,
+        onedriveLastSyncedAt: FieldValue.serverTimestamp(),
+        [FOLDER_LOCK_FIELD]: FieldValue.delete(),
+      });
+    return { folder: { ...folder, parentId: folder.parentId ?? parentId }, created: true };
+  } catch (e) {
+    await releaseFolderClaim(submissionId);
+    throw e;
+  }
+}
 
-  await graphUploadFile({
-    accessToken: args.accessToken,
-    drivePath: `${folderPath}/${docxFilename}`,
-    bytes: new Uint8Array(buffer),
-    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
-  });
+/**
+ * Puts the case folder into the stage folder of the case's CURRENT status, with single PATCH
+ * moves. Re-reads the status after each move, so if two stage changes race, the folder ends in
+ * the stage of the last change ("last stage wins"). Returns the folder and whether it moved.
+ */
+async function placeFolderInCurrentStage(args: {
+  accessToken: string;
+  submissionId: string;
+  folder: DriveItemDetails;
+  fallbackStatus: CaseStatus;
+}): Promise<{ folder: DriveItemDetails; moved: boolean; status: CaseStatus }> {
+  let folder = args.folder;
+  let moved = false;
+  let status = args.fallbackStatus;
+  for (let i = 0; i < 3; i++) {
+    const latest = await loadWorkspaceCaseForSubmission(args.submissionId);
+    status = latest?.status ?? args.fallbackStatus;
+    const parentId = await stageFolderId(args.accessToken, status);
+    if (folder.parentId === parentId) break;
+    folder = await graphMoveItemToParent({
+      accessToken: args.accessToken,
+      itemId: folder.id,
+      newParentId: parentId,
+      currentName: folder.name,
+    });
+    if (!folder.parentId) folder = { ...folder, parentId };
+    moved = true;
+  }
+  return { folder, moved, status };
+}
 
-  await getAdminFirestore()
-    .collection("submissions")
-    .doc(args.submissionId)
-    .update({ onedriveLastSyncedAt: FieldValue.serverTimestamp() });
+function safeReason(e: unknown, fallback: string): string {
+  if (e instanceof CaseFolderBusyError) return e.message;
+  if (e instanceof Error && e.name === "GraphRequestError") return e.message; // status + code only
+  return fallback;
 }
 
 // ─── Public API ─────────────────────────────────────────────────────────────
@@ -284,18 +388,13 @@ export type OneDriveSyncResult =
   | { ok: false; reason: string };
 
 /**
- * Push a submission to OneDrive: creates a subfolder named by case reference,
- * uploads the metadata DOCX (named with the report title) and all attachments
- * (with their original filenames) into that subfolder.
- *
- * Folder structure:
- *   {root}/{stage}/{CASE-REF}/
- *     {Title}.docx          ← metadata summary
- *     original-name.jpg     ← reporter attachments as-is
- *     audio-clip.mp3
+ * Push a new submission to OneDrive: creates its case folder in the current stage with the
+ * metadata DOCX and all attachments.
  *
- * - If already synced (onedriveItemId set), skips unless `force: true`.
- * - Decrypts the payload server-side (no UI permission gate needed here).
+ * - If already synced (onedriveItemId set), skips unless `force: true`. This is called for every
+ *   case on each board load, so the skip must stay cheap (no Graph call).
+ * - With `force`, re-uploads the DOCX and attachments into the EXISTING case folder (found by ID
+ *   or path); a folder is only created when none exists.
  */
 export async function pushSubmissionToOneDrive(
   submissionId: string,
@@ -304,92 +403,49 @@ export async function pushSubmissionToOneDrive(
   if (!isOneDriveEnabled()) {
     return { ok: false, reason: "OneDrive integration is not enabled for this workspace." };
   }
-
   const accessToken = await getValidWorkspaceAccessToken();
   if (!accessToken) {
     return { ok: false, reason: "OneDrive is not connected. Connect it in workspace settings." };
   }
-
   const workspaceCase = await loadWorkspaceCaseForSubmission(submissionId);
-  if (!workspaceCase) {
-    return { ok: false, reason: "Submission not found." };
-  }
+  if (!workspaceCase) return { ok: false, reason: "Submission not found." };
 
-  // Skip if already synced (unless forced).
   if (workspaceCase.onedriveItemId && !opts.force) {
     return { ok: true, action: "skipped", webUrl: workspaceCase.onedriveWebUrl };
   }
 
-  // Decrypt payload — needed for title, body, and attachments stored in the payload.
-  let decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
-  const enc = workspaceCase.encryptedPayload?.trim();
-  if (enc) {
-    try {
-      const json = decryptEncryptedPayloadFieldToJson(enc);
-      decryptedFiling = extractDecryptedFiling(json);
-    } catch {
-      decryptedFiling = undefined;
+  try {
+    const { folder, created } = await ensureCaseFolder({
+      accessToken,
+      submissionId,
+      likelyStages: [workspaceCase.status],
+    });
+    if (!created) {
+      const wc = (await loadWorkspaceCaseForSubmission(submissionId)) ?? workspaceCase;
+      const decryptedFiling = decryptFiling(wc);
+      const docxFilename = await writeCaseDocx({ accessToken, folderId: folder.id, workspaceCase: wc, decryptedFiling, status: wc.status });
+      await uploadAttachmentsIntoFolder({ accessToken, folderId: folder.id, attachments: attachmentsFor(wc, decryptedFiling) });
+      await getAdminFirestore().collection("submissions").doc(submissionId).update({
+        onedriveItemId: folder.id,
+        onedriveWebUrl: folder.webUrl ?? null,
+        onedriveFilename: folder.name,
+        onedriveDocxFilename: docxFilename,
+        onedriveLastSyncedAt: FieldValue.serverTimestamp(),
+      });
     }
+    console.log(`[onedrive] push case=${submissionId} result=${created ? "created" : "updated"}`);
+    return { ok: true, action: "uploaded", webUrl: folder.webUrl };
+  } catch (e) {
+    console.error(`[onedrive] push case=${submissionId} result=error type=${oneDriveErrorType(e)}`);
+    return { ok: false, reason: safeReason(e, "OneDrive upload failed.") };
   }
-
-  const display = getSubmissionDisplay({ submission: workspaceCase, decryptedFiling });
-  const item = mapSubmissionToItem({ submission: workspaceCase, decryptedFiling });
-
-  // ── Subfolder ────────────────────────────────────────────────────────────────
-  const folderName = await buildFolderName(submissionId, display, workspaceCase.encryptedPayload);
-  const folderPath = buildSubmissionFolderPath(workspaceCase.status, folderName);
-  const folder = await graphEnsureFolder({ accessToken, folderPath });
-
-  // ── DOCX (metadata summary) ──────────────────────────────────────────────────
-  const docxFilename = buildExportDocxFilename(display) || asciiFallbackExportFilename(display);
-  const buffer = await buildSubmissionDocxBuffer({
-    submission: workspaceCase,
-    display,
-    item,
-    generatedAtIso: new Date().toISOString(),
-    locale: WORKSPACE_DOCX_LOCALE,
-  });
-  await graphUploadFile({
-    accessToken,
-    drivePath: `${folderPath}/${docxFilename}`,
-    bytes: new Uint8Array(buffer),
-    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
-  });
-
-  // ── Attachments ──────────────────────────────────────────────────────────────
-  // Prefer decrypted filing attachments (most complete); fall back to Firestore-level.
-  const attachments =
-    (decryptedFiling?.attachments?.length ?? 0) > 0
-      ? (decryptedFiling?.attachments ?? [])
-      : (workspaceCase.attachments ?? []);
-
-  await uploadAttachmentsToFolder({ accessToken, folderPath, attachments });
-
-  // ── Persist subfolder ID + DOCX filename to Firestore ───────────────────────
-  await getAdminFirestore()
-    .collection("submissions")
-    .doc(submissionId)
-    .update({
-      onedriveItemId: folder.id,
-      onedriveWebUrl: folder.webUrl ?? null,
-      onedriveFilename: folderName,
-      onedriveDocxFilename: docxFilename,   // exact filename, read back on every refresh
-      onedriveLastSyncedAt: FieldValue.serverTimestamp(),
-    });
-
-  return { ok: true, action: "uploaded", webUrl: folder.webUrl };
 }
 
 /**
- * Refresh the metadata DOCX for a submission that is already on OneDrive.
- *
- * Regenerates the DOCX with current submission data and overwrites it in the
- * existing subfolder. Attachments are not touched (they don't change). If the
- * submission hasn't been exported yet, falls back to a full push.
- *
- * Use this when dashboard content changes (notes, priority, assignee) and
- * the editor wants the OneDrive DOCX to reflect those changes without a
- * stage change or full re-export.
+ * Refresh the metadata DOCX of a submission: overwrites the DOCX inside the EXISTING case folder
+ * (found by stored ID, else by path). Never creates a second folder; creates one (with all files)
+ * only when the case has no folder at all. If the folder sits in the wrong stage it is moved to
+ * the current one. Attachments are not re-uploaded (they don't change).
  */
 export async function refreshSubmissionDocxInOneDrive(
   submissionId: string,
@@ -398,26 +454,13 @@ export async function refreshSubmissionDocxInOneDrive(
   if (!isOneDriveEnabled()) {
     return { ok: false, reason: "OneDrive integration is not enabled for this workspace." };
   }
-
   const accessToken = await getValidWorkspaceAccessToken();
-  if (!accessToken) {
-    return { ok: false, reason: "OneDrive is not connected." };
-  }
+  if (!accessToken) return { ok: false, reason: "OneDrive is not connected." };
 
   const workspaceCase = await loadWorkspaceCaseForSubmission(submissionId);
-  if (!workspaceCase) {
-    return { ok: false, reason: "Submission not found." };
-  }
-
-  const { onedriveItemId, onedriveFilename } = workspaceCase;
+  if (!workspaceCase) return { ok: false, reason: "Submission not found." };
 
-  // No existing export — fall back to a full push.
-  if (!onedriveItemId || !onedriveFilename) {
-    return pushSubmissionToOneDrive(submissionId);
-  }
-
-  // If a changelog entry is provided, persist it to Firestore before refreshing
-  // so buildSubmissionDocxBuffer can read it from workspaceCase.onedriveChangeLog.
+  // Persist the change-log entry first so the regenerated DOCX includes it.
   if (lastChangedBy) {
     try {
       await getAdminFirestore()
@@ -435,155 +478,122 @@ export async function refreshSubmissionDocxInOneDrive(
   }
 
   try {
-    await refreshDocxInFolder({
+    const ensured = await ensureCaseFolder({ accessToken, submissionId, likelyStages: [workspaceCase.status] });
+    if (ensured.created) {
+      console.log(`[onedrive] refresh case=${submissionId} result=created`);
+      return { ok: true, action: "uploaded", webUrl: ensured.folder.webUrl };
+    }
+    const placed = await placeFolderInCurrentStage({
       accessToken,
       submissionId,
-      status: workspaceCase.status,
-      folderName: onedriveFilename,
+      folder: ensured.folder,
+      fallbackStatus: workspaceCase.status,
+    });
+    const wc = (await loadWorkspaceCaseForSubmission(submissionId)) ?? workspaceCase;
+    const docxFilename = await writeCaseDocx({
+      accessToken,
+      folderId: placed.folder.id,
+      workspaceCase: wc,
+      decryptedFiling: decryptFiling(wc),
+      status: placed.status,
       lastChangedBy,
     });
-    return { ok: true, action: "uploaded", webUrl: workspaceCase.onedriveWebUrl };
+    await getAdminFirestore().collection("submissions").doc(submissionId).update({
+      onedriveItemId: placed.folder.id,
+      onedriveWebUrl: placed.folder.webUrl ?? wc.onedriveWebUrl ?? null,
+      onedriveFilename: placed.folder.name || wc.onedriveFilename,
+      onedriveDocxFilename: docxFilename,
+      onedriveLastSyncedAt: FieldValue.serverTimestamp(),
+    });
+    console.log(`[onedrive] refresh case=${submissionId} result=${placed.moved ? "updated_and_moved" : "updated"}`);
+    return { ok: true, action: "uploaded", webUrl: placed.folder.webUrl ?? wc.onedriveWebUrl };
   } catch (e) {
-    return { ok: false, reason: e instanceof Error ? e.message : "DOCX refresh failed." };
+    console.error(`[onedrive] refresh case=${submissionId} result=error type=${oneDriveErrorType(e)}`);
+    return { ok: false, reason: safeReason(e, "DOCX refresh failed.") };
   }
 }
 
 /**
- * Move a submission's OneDrive file to the folder corresponding to `toStatus`.
+ * Stage move: moves the case's ONE folder (DOCX + all attachments) into the stage folder for
+ * `toStatus` with a single Graph PATCH (by stored item ID), then regenerates the DOCX inside it.
  *
- * - If no `onedriveItemId` exists, falls back to a fresh upload.
- * - If OneDrive is not connected or not enabled, returns `{ ok: false }`.
+ * - Folder missing (ID gone, deleted, never created): found by path, else re-created with all
+ *   files directly in the target stage.
+ * - Races: the final location follows the case's latest Firestore status (last stage wins); folder
+ *   creation is claimed in Firestore so no duplicate folders are made.
+ * - Logs exactly one line: case ID, from-stage, to-stage, result (and error type). No titles or
+ *   file names.
  */
 export async function moveSubmissionToStageInOneDrive(
   submissionId: string,
   toStatus: CaseStatus,
   actor: { uid: string; role: string },
+  fromStatus?: CaseStatus,
 ): Promise<OneDriveSyncResult> {
+  const log = (result: string, type?: string) =>
+    (result === "error" ? console.error : console.log)(
+      `[onedrive] move case=${submissionId} from=${fromStatus ?? "unknown"} to=${toStatus} result=${result}${type ? ` type=${type}` : ""}`,
+    );
+
   if (!isOneDriveEnabled()) {
+    log("skipped", "not_enabled");
     return { ok: false, reason: "OneDrive integration is not enabled for this workspace." };
   }
-
   const accessToken = await getValidWorkspaceAccessToken();
   if (!accessToken) {
+    log("skipped", "not_connected");
     return { ok: false, reason: "OneDrive is not connected." };
   }
 
-  const workspaceCase = await loadWorkspaceCaseForSubmission(submissionId);
-  if (!workspaceCase) {
-    return { ok: false, reason: "Submission not found." };
-  }
-
-  const { onedriveItemId, onedriveFilename } = workspaceCase;
-
-  // No existing OneDrive item — fresh upload: create subfolder + DOCX + attachments.
-  if (!onedriveItemId) {
-    let decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
-    const enc = workspaceCase.encryptedPayload?.trim();
-    if (enc) {
-      try {
-        const json = decryptEncryptedPayloadFieldToJson(enc);
-        decryptedFiling = extractDecryptedFiling(json);
-      } catch {
-        decryptedFiling = undefined;
-      }
-    }
-
-    const display = getSubmissionDisplay({ submission: workspaceCase, decryptedFiling });
-    const item = mapSubmissionToItem({ submission: workspaceCase, decryptedFiling });
-
-    const folderName = await buildFolderName(submissionId, display, workspaceCase.encryptedPayload);
-    const folderPath = buildSubmissionFolderPath(toStatus, folderName);
-    const folder = await graphEnsureFolder({ accessToken, folderPath });
-
-    const docxFilename = buildExportDocxFilename(display) || asciiFallbackExportFilename(display);
-    const buffer = await buildSubmissionDocxBuffer({
-      submission: workspaceCase,
-      display,
-      item,
-      generatedAtIso: new Date().toISOString(),
-      locale: WORKSPACE_DOCX_LOCALE,
+  try {
+    const ensured = await ensureCaseFolder({
+      accessToken,
+      submissionId,
+      likelyStages: uniqueStages([fromStatus, toStatus]),
     });
-    await graphUploadFile({
+    const placed = await placeFolderInCurrentStage({
       accessToken,
-      drivePath: `${folderPath}/${docxFilename}`,
-      bytes: new Uint8Array(buffer),
-      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
+      submissionId,
+      folder: ensured.folder,
+      fallbackStatus: toStatus,
     });
 
-    const attachments =
-      (decryptedFiling?.attachments?.length ?? 0) > 0
-        ? (decryptedFiling?.attachments ?? [])
-        : (workspaceCase.attachments ?? []);
-    await uploadAttachmentsToFolder({ accessToken, folderPath, attachments });
-
-    await getAdminFirestore()
-      .collection("submissions")
-      .doc(submissionId)
-      .update({
-        onedriveItemId: folder.id,
-        onedriveWebUrl: folder.webUrl ?? null,
-        onedriveFilename: folderName,
-        onedriveDocxFilename: docxFilename,
-        onedriveLastSyncedAt: FieldValue.serverTimestamp(),
+    const actionLabel = `moved to ${placed.status}`;
+    const wc = await loadWorkspaceCaseForSubmission(submissionId);
+    if (!wc) throw new Error("Submission not found.");
+    const patch: Record<string, unknown> = {
+      onedriveItemId: placed.folder.id,
+      onedriveWebUrl: placed.folder.webUrl ?? wc.onedriveWebUrl ?? null,
+      onedriveFilename: placed.folder.name || wc.onedriveFilename,
+      onedriveLastSyncedAt: FieldValue.serverTimestamp(),
+      onedriveChangeLog: FieldValue.arrayUnion({
+        action: actionLabel,
+        uid: actor.uid,
+        role: actor.role,
+        ts: new Date().toISOString(),
+      }),
+    };
+    if (!ensured.created) {
+      // Regenerate the DOCX in place so it shows the new stage (same filename → overwritten).
+      patch.onedriveDocxFilename = await writeCaseDocx({
+        accessToken,
+        folderId: placed.folder.id,
+        workspaceCase: wc,
+        decryptedFiling: decryptFiling(wc),
+        status: placed.status,
+        lastChangedBy: { uid: actor.uid, role: actor.role, action: actionLabel },
       });
-
-    return { ok: true, action: "uploaded", webUrl: folder.webUrl };
-  }
-
-  // Decrypt payload for folder creation.
-  let decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
-  const enc = workspaceCase.encryptedPayload?.trim();
-  if (enc) {
-    try {
-      const json = decryptEncryptedPayloadFieldToJson(enc);
-      decryptedFiling = extractDecryptedFiling(json);
-    } catch { decryptedFiling = undefined; }
-  }
-
-  const folderName = await buildFolderName(
-    submissionId,
-    getSubmissionDisplay({ submission: workspaceCase, decryptedFiling }),
-    workspaceCase.encryptedPayload,
-  );
-
-  const actionLabel = `moved to ${toStatus}`;
-
-  // Create fresh folder in destination stage with metadata DOCX + reporter DOCX.
-  const result = await createStageFolder({
-    accessToken,
-    submissionId,
-    workspaceCase,
-    decryptedFiling,
-    currentStatus: toStatus,
-    folderName,
-    actor,
-    actionLabel,
-  });
-
-  if (!result) {
-    return { ok: false, reason: "Failed to create stage folder in OneDrive." };
+    }
+    await getAdminFirestore().collection("submissions").doc(submissionId).update(patch);
+
+    log(ensured.created ? "recreated" : placed.moved ? "moved" : "already_there");
+    return {
+      ok: true,
+      action: ensured.created ? "uploaded" : "moved",
+      webUrl: placed.folder.webUrl ?? wc.onedriveWebUrl,
+    };
+  } catch (e) {
+    log("error", e instanceof CaseFolderBusyError ? "create_in_progress" : oneDriveErrorType(e));
+    return { ok: false, reason: safeReason(e, "OneDrive move failed.") };
   }
-
-  // Update Firestore with new folder details.
-  const changeEntry = {
-    action: actionLabel,
-    uid: actor.uid,
-    role: actor.role,
-    ts: new Date().toISOString(),
-  };
-
-  await getAdminFirestore()
-    .collection("submissions")
-    .doc(submissionId)
-    .update({
-      onedriveItemId: result.folder.id,
-      onedriveWebUrl: result.folder.webUrl ?? null,
-      onedriveFilename: folderName,
-      onedriveDocxFilename: result.docxFilename,
-      onedriveLastSyncedAt: FieldValue.serverTimestamp(),
-      onedriveChangeLog: FieldValue.arrayUnion(changeEntry),
-    });
-
-  return { ok: true, action: "moved", webUrl: result.folder.webUrl };
 }
-
diff --git a/app/_lib/server/workspaceOneDriveGraph.ts b/app/_lib/server/workspaceOneDriveGraph.ts
index 1ad781c..95472de 100644
--- a/app/_lib/server/workspaceOneDriveGraph.ts
+++ b/app/_lib/server/workspaceOneDriveGraph.ts
@@ -410,3 +410,175 @@ export async function graphListFolderChildren(args: {
 
   return results;
 }
+
+// ─── Case-folder helpers (stage move / refresh) ─────────────────────────────
+
+/**
+ * Graph request failure with the HTTP status and Graph error code only. The message is generic
+ * on purpose: Graph messages can echo paths, and paths contain story titles.
+ */
+export class GraphRequestError extends Error {
+  constructor(
+    readonly op: string,
+    readonly status: number,
+    readonly code: string | null,
+  ) {
+    super(`OneDrive ${op} failed (HTTP ${status}${code ? `, ${code}` : ""}).`);
+    this.name = "GraphRequestError";
+  }
+}
+
+function graphErrorCode(json: unknown): string | null {
+  if (!json || typeof json !== "object") return null;
+  const err = (json as Record<string, unknown>).error;
+  if (!err || typeof err !== "object") return null;
+  const code = (err as Record<string, unknown>).code;
+  return typeof code === "string" ? code : null;
+}
+
+/** Short, log-safe classification of an error (no names, paths or titles). */
+export function oneDriveErrorType(e: unknown): string {
+  if (e instanceof GraphRequestError) return `${e.op}_http_${e.status}${e.code ? `_${e.code}` : ""}`;
+  return "exception";
+}
+
+export type DriveItemDetails = GraphFileItem & {
+  parentId: string | null;
+  isFolder: boolean;
+};
+
+function toDetails(json: unknown): DriveItemDetails | null {
+  const item = json as Record<string, unknown> | null;
+  if (!item || typeof item.id !== "string") return null;
+  const parent = item.parentReference as Record<string, unknown> | undefined;
+  return {
+    id: item.id,
+    name: typeof item.name === "string" ? item.name : "",
+    webUrl: typeof item.webUrl === "string" ? item.webUrl : null,
+    parentId: parent && typeof parent.id === "string" ? parent.id : null,
+    isFolder: !!item.folder,
+  };
+}
+
+/**
+ * Item details by ID. Returns null only when the item is gone (404/410, which includes items in
+ * the recycle bin). Any other failure THROWS, so a transient Graph error never looks like
+ * "folder missing" and never triggers a duplicate re-create.
+ */
+export async function graphGetItemDetailsById(args: {
+  accessToken: string;
+  itemId: string;
+}): Promise<DriveItemDetails | null> {
+  const res = await fetch(
+    `${GRAPH_BASE}/me/drive/items/${encodeURIComponent(args.itemId)}?$select=id,name,webUrl,parentReference,folder,file`,
+    { headers: { Authorization: `Bearer ${args.accessToken}` }, cache: "no-store" },
+  );
+  if (res.status === 404 || res.status === 410) return null;
+  const json = await parseGraphJson(res);
+  if (!res.ok) throw new GraphRequestError("get_item", res.status, graphErrorCode(json));
+  return toDetails(json);
+}
+
+/** Item details by drive-relative path. Null on 404; other failures throw (see above). */
+export async function graphGetItemDetailsByPath(args: {
+  accessToken: string;
+  drivePath: string;
+}): Promise<DriveItemDetails | null> {
+  const res = await fetch(
+    `${GRAPH_BASE}/me/drive/root:/${encodeDrivePath(args.drivePath)}?$select=id,name,webUrl,parentReference,folder,file`,
+    { headers: { Authorization: `Bearer ${args.accessToken}` }, cache: "no-store" },
+  );
+  if (res.status === 404) return null;
+  const json = await parseGraphJson(res);
+  if (!res.ok) throw new GraphRequestError("get_path", res.status, graphErrorCode(json));
+  return toDetails(json);
+}
+
+/**
+ * Creates a NEW folder named `name` inside the folder `parentId`. Conflict behaviour "rename":
+ * if a folder with that name already exists (e.g. another case with the same title), Graph
+ * creates "name 1" instead — it never merges into or overwrites an existing folder.
+ * Returns the created folder (its `name` is the final, possibly renamed, name).
+ */
+export async function graphCreateChildFolder(args: {
+  accessToken: string;
+  parentId: string;
+  name: string;
+}): Promise<DriveItemDetails> {
+  const res = await fetch(`${GRAPH_BASE}/me/drive/items/${encodeURIComponent(args.parentId)}/children`, {
+    method: "POST",
+    headers: { Authorization: `Bearer ${args.accessToken}`, "Content-Type": "application/json" },
+    body: JSON.stringify({ name: args.name, folder: {}, "@microsoft.graph.conflictBehavior": "rename" }),
+  });
+  const json = await parseGraphJson(res);
+  if (!res.ok) throw new GraphRequestError("create_folder", res.status, graphErrorCode(json));
+  const details = toDetails(json);
+  if (!details) throw new GraphRequestError("create_folder", res.status, "no_id");
+  return { ...details, isFolder: true };
+}
+
+/**
+ * Moves an item (here: a whole case folder, with everything inside it) under `newParentId` with a
+ * single PATCH of parentReference, keeping its name.
+ *
+ * Name conflicts never overwrite anything: the request asks for conflictBehavior=rename. If the
+ * drive still answers 409 (OneDrive personal ignores conflictBehavior on move), the move is retried
+ * with an explicit unused name "name (2)", "name (3)", … up to 9.
+ */
+export async function graphMoveItemToParent(args: {
+  accessToken: string;
+  itemId: string;
+  newParentId: string;
+  currentName: string;
+}): Promise<DriveItemDetails> {
+  const attempt = async (name: string | null) =>
+    fetch(
+      `${GRAPH_BASE}/me/drive/items/${encodeURIComponent(args.itemId)}?@microsoft.graph.conflictBehavior=rename`,
+      {
+        method: "PATCH",
+        headers: { Authorization: `Bearer ${args.accessToken}`, "Content-Type": "application/json" },
+        body: JSON.stringify({ parentReference: { id: args.newParentId }, ...(name ? { name } : {}) }),
+      },
+    );
+
+  let res = await attempt(null);
+  for (let n = 2; res.status === 409 && n <= 9; n++) {
+    res = await attempt(`${args.currentName} (${n})`);
+  }
+  const json = await parseGraphJson(res);
+  if (!res.ok) throw new GraphRequestError("move", res.status, graphErrorCode(json));
+  const details = toDetails(json);
+  if (!details) throw new GraphRequestError("move", res.status, "no_id");
+  return details;
+}
+
+/**
+ * Uploads (creates or replaces) `filename` directly inside the folder `folderId`, addressed by the
+ * folder's ID, so the file always lands in the case folder wherever it currently is.
+ * Simple upload: files up to ~4 MB.
+ */
+export async function graphUploadFileToFolder(args: {
+  accessToken: string;
+  folderId: string;
+  filename: string;
+  bytes: Uint8Array;
+  mimeType: string;
+}): Promise<GraphFileItem> {
+  const res = await fetch(
+    `${GRAPH_BASE}/me/drive/items/${encodeURIComponent(args.folderId)}:/${encodeURIComponent(args.filename)}:/content`,
+    {
+      method: "PUT",
+      headers: { Authorization: `Bearer ${args.accessToken}`, "Content-Type": args.mimeType },
+      body: Buffer.from(args.bytes),
+    },
+  );
+  const json = await parseGraphJson(res);
+  if (!res.ok) throw new GraphRequestError("upload", res.status, graphErrorCode(json));
+  const item = json as Record<string, unknown>;
+  if (typeof item?.id !== "string") throw new GraphRequestError("upload", res.status, "no_id");
+  return {
+    id: item.id,
+    name: typeof item.name === "string" ? item.name : args.filename,
+    webUrl: typeof item.webUrl === "string" ? item.webUrl : null,
+  };
+}
diff --git a/app/api/admin/submissions/[id]/assign-owner/route.ts b/app/api/admin/submissions/[id]/assign-owner/route.ts
index 5fa24b3..64cfcf0 100644
--- a/app/api/admin/submissions/[id]/assign-owner/route.ts
+++ b/app/api/admin/submissions/[id]/assign-owner/route.ts
@@ -10,6 +10,7 @@ import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
 import { isWorkspaceUserActive, type WorkspaceUserProfile } from "@/app/_lib/workspace/userProfile";
 import { refreshSubmissionDocxInOneDrive } from "@/app/_lib/server/submissionOneDriveSyncServer";
 import { notifyAssignment } from "@/app/_lib/server/notifications";
+import { resolveCaseTitleServer } from "@/app/_lib/server/caseTitleServer";
 import { referenceFromId, normalizeSubmissionToCase } from "@/app/_lib/caseWorkspaceModel";
 
 type RouteParams = { params: Promise<{ id: string }> };
@@ -108,12 +109,13 @@ export async function POST(request: NextRequest, context: RouteParams) {
     // source of truth for CASE-XXXXX format and is always consistent.
     const caseRef = referenceFromId(id);
     const workspaceCase = normalizeSubmissionToCase(id, subSnap.data() ?? {});
-    const caseTitle = workspaceCase.title.trim() || undefined;
     // after(): runs once the response is sent, but Vercel keeps the function alive until it
     // finishes (waitUntil), so the bell write and email can no longer be cut off by a freeze.
     after(async () => {
       console.log("[assign-owner] notifyAssignment start path=notifications/{uid}/items");
       try {
+        // Story title, decrypted server-side like the case page; null ⇒ the case reference is shown.
+        const caseTitle = resolveCaseTitleServer(workspaceCase);
         await notifyAssignment({ caseId: id, caseRef, caseTitle, assigneeUid: uid, actorUid: admin.uid, actorEmail: admin.adminEmail });
       } catch (e) {
         const msg = e instanceof Error ? e.message : String(e);
diff --git a/app/api/admin/submissions/[id]/workflow-status/route.ts b/app/api/admin/submissions/[id]/workflow-status/route.ts
index e6fdaac..b3e41f8 100644
--- a/app/api/admin/submissions/[id]/workflow-status/route.ts
+++ b/app/api/admin/submissions/[id]/workflow-status/route.ts
@@ -17,6 +17,7 @@ import {
 import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
 import { moveSubmissionToStageInOneDrive } from "@/app/_lib/server/submissionOneDriveSyncServer";
 import { notifyStageDesigned } from "@/app/_lib/server/notifications";
+import { resolveCaseTitleServer } from "@/app/_lib/server/caseTitleServer";
 
 type RouteParams = { params: Promise<{ id: string }> };
 
@@ -125,13 +126,11 @@ export async function POST(request: NextRequest, context: RouteParams) {
         typeof workspaceCase.referenceCode === "string" && workspaceCase.referenceCode.trim()
           ? workspaceCase.referenceCode.trim()
           : id;
-      const caseTitle =
-        typeof workspaceCase.title === "string" && workspaceCase.title.trim()
-          ? workspaceCase.title.trim()
-          : undefined;
       after(async () => {
         console.log("[workflow-status] notifyStageDesigned start");
         try {
+          // Story title, decrypted server-side like the case page; null ⇒ the case reference is shown.
+          const caseTitle = resolveCaseTitleServer(workspaceCase);
           await notifyStageDesigned({ caseId: id, caseRef, caseTitle, actorUid: admin.uid, actorEmail: admin.adminEmail });
         } catch (e) {
           const msg = e instanceof Error ? e.message : String(e);
@@ -144,17 +143,14 @@ export async function POST(request: NextRequest, context: RouteParams) {
     // Failures here must never block the workflow response — OneDrive is auxiliary.
     let onedrive: { synced: boolean; action?: string; error?: string } = { synced: false };
     try {
-      const syncResult = await moveSubmissionToStageInOneDrive(id, target, { uid: admin.uid, role: role! });
-      if (syncResult.ok) {
-        onedrive = { synced: true, action: syncResult.action };
-      } else {
-        onedrive = { synced: false, error: syncResult.reason };
-        console.error("[OneDrive sync]", syncResult.reason);
-      }
-    } catch (e) {
-      const msg = e instanceof Error ? e.message : String(e);
-      onedrive = { synced: false, error: msg };
-      console.error("[OneDrive sync]", msg);
+      // The sync logs one line per move itself (case ID, from, to, result) — no titles or names.
+      const syncResult = await moveSubmissionToStageInOneDrive(id, target, { uid: admin.uid, role: role! }, current);
+      onedrive = syncResult.ok
+        ? { synced: true, action: syncResult.action }
+        : { synced: false, error: syncResult.reason };
+    } catch {
+      onedrive = { synced: false, error: "OneDrive move failed." };
+      console.error(`[onedrive] move case=${id} from=${current} to=${target} result=error type=exception`);
     }
 
     return NextResponse.json({ ok: true, onedrive });
diff --git a/app/globals.css b/app/globals.css
index a9cca6c..1b737f0 100644
--- a/app/globals.css
+++ b/app/globals.css
@@ -581,6 +581,16 @@ a:hover {
   font-size: var(--fs-sm);
   color: var(--text);
   line-height: 1.4;
+  /* Story titles can be long: show at most three lines. */
+  display: -webkit-box;
+  -webkit-line-clamp: 3;
+  -webkit-box-orient: vertical;
+  overflow: hidden;
+  overflow-wrap: anywhere;
+}
+
+.notif-title {
+  font-weight: 600;
 }
 
 .notif-actor {
diff --git a/app/_lib/notificationText.ts b/app/_lib/notificationText.ts
new file mode 100644
index 0000000..2c66591
--- /dev/null
+++ b/app/_lib/notificationText.ts
@@ -0,0 +1,70 @@
+/**
+ * Pure text helpers for notification titles (email + bell). No server/client deps, so the
+ * bell and the server share them.
+ */
+
+/** C0/C1 controls, line/paragraph separators, BOM, and every bidi mark/embedding/override/isolate. */
+const UNSAFE_CHARS =
+  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/g;
+
+/** Truncates by code point (never splits a surrogate pair) and appends "…" when cut. */
+export function truncateWithEllipsis(text: string, maxLen: number): string {
+  const chars = Array.from(text);
+  if (chars.length <= maxLen) return text;
+  return `${chars.slice(0, Math.max(1, maxLen - 1)).join("").trimEnd()}…`;
+}
+
+/**
+ * Cleans a story title for display in a notification: NFC, removes control and bidi-override
+ * characters (so a title can't reorder the surrounding text), collapses whitespace, caps length.
+ * Returns null when nothing printable is left.
+ */
+export function sanitizeNotificationTitle(raw: string | null | undefined, maxLen = 200): string | null {
+  if (typeof raw !== "string") return null;
+  const cleaned = raw.normalize("NFC").replace(UNSAFE_CHARS, " ").replace(/\s+/g, " ").trim();
+  if (!cleaned) return null;
+  return truncateWithEllipsis(cleaned, maxLen);
+}
+
+export function escapeHtml(text: string): string {
+  return text
+    .replace(/&/g, "&amp;")
+    .replace(/</g, "&lt;")
+    .replace(/>/g, "&gt;")
+    .replace(/"/g, "&quot;")
+    .replace(/'/g, "&#39;");
+}
+
+/**
+ * Fills `{title}` (and any other `{key}`) in a template for an HTML email body.
+ * The template text and every value are HTML-escaped; the title is wrapped in
+ * <bdi dir="auto"> so Arabic and Latin text never reorder around it.
+ */
+export function fillTemplateHtml(template: string, vars: { title: string } & Record<string, string>): string {
+  return template
+    .split(/(\{\w+\})/g)
+    .map((part) => {
+      const m = /^\{(\w+)\}$/.exec(part);
+      if (!m) return escapeHtml(part);
+      const value = vars[m[1]];
+      if (value === undefined) return escapeHtml(part);
+      return m[1] === "title" ? `<bdi dir="auto">${escapeHtml(value)}</bdi>` : escapeHtml(value);
+    })
+    .join("");
+}
+
+/**
+ * Fills `{key}` placeholders for plain text. With `isolate`, the title is wrapped in
+ * FSI…PDI (U+2068/U+2069) so it can't reorder the surrounding text in plain-text clients.
+ */
+export function fillTemplateText(
+  template: string,
+  vars: { title: string } & Record<string, string>,
+  opts: { isolate?: boolean } = {},
+): string {
+  return template.replace(/\{(\w+)\}/g, (whole, key: string) => {
+    const value = vars[key];
+    if (value === undefined) return whole;
+    return key === "title" && opts.isolate ? `\u2068${value}\u2069` : value;
+  });
+}
diff --git a/app/_lib/server/caseTitleServer.ts b/app/_lib/server/caseTitleServer.ts
new file mode 100644
index 0000000..da0cc63
--- /dev/null
+++ b/app/_lib/server/caseTitleServer.ts
@@ -0,0 +1,29 @@
+import "server-only";
+
+import type { WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
+import { extractDecryptedFiling } from "@/app/_lib/decryptedSubmissionReadout";
+import { getRealSubmissionTitle, getSubmissionDisplay } from "@/app/_lib/items/getSubmissionDisplay";
+import { decryptEncryptedPayloadFieldToJson } from "@/app/_lib/server/decryptEncryptedPayload";
+
+/**
+ * The case's story title, resolved server-side exactly like the case page: decrypt the payload
+ * (if any), extract the filing, then pick the display title. Returns null when the payload can't
+ * be read or only a placeholder title exists — callers then fall back to the case reference.
+ * Never logs the title or any payload content.
+ */
+export function resolveCaseTitleServer(workspaceCase: WorkspaceCase): string | null {
+  let decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
+  const enc = workspaceCase.encryptedPayload?.trim();
+  if (enc) {
+    try {
+      decryptedFiling = extractDecryptedFiling(decryptEncryptedPayloadFieldToJson(enc));
+    } catch {
+      decryptedFiling = undefined;
+    }
+  }
+  try {
+    return getRealSubmissionTitle(getSubmissionDisplay({ submission: workspaceCase, decryptedFiling }));
+  } catch {
+    return null;
+  }
+}
```
