# Desk redesign — final pass (2026-11-29)

Branch: `feat/desk-redesign`. Not merged, nothing pushed to main.

## 1. Notification + email wording: الحالة → المادة

File: `app/_lib/i18n/ar.ts` (`notificationLabels`). Only string literals changed. `app/_lib/server/notifications.ts` (sending logic, triggers, recipients, `after()`) is untouched. It always resolves the Arabic labels (`applyLocaleToLabels(base, "ar")`, line 39), so these are the strings written into bell docs and emails at send time.

| Key | Used in | Old | New |
|---|---|---|---|
| assignedTitle | bell title + assignment email heading/text | تم إسناد حالة | تم إسناد مادة |
| assignedBody | bell body + assignment email body | تم تعيينك على الحالة {ref}. | تم تعيينك على المادة {ref}. |
| designedTitle | bell title + designed email heading/text | حالة جاهزة للنشر | مادة جاهزة للنشر |
| designedBody | bell body + designed email body | الحالة {ref} جاهزة للنشر. | المادة {ref} جاهزة للنشر. |
| emailSubjectAssigned | assignment email subject | تم تعيينك على الحالة {ref} | تم تعيينك على المادة {ref} |
| emailSubjectDesigned | designed email subject | الحالة {ref} جاهزة للنشر | المادة {ref} جاهزة للنشر |
| emailViewCase | CTA button in both emails | عرض الحالة | عرض المادة |

Reasoning:
- The two titles use the indefinite form (حالة, not الحالة). They name a case in the same way, so I changed them to مادة as well to keep the wording consistent with newSubmissionTitle (مادة جديدة). Revert those two lines if you only wanted the definite form changed.
- حالة and مادة are both feminine, so جاهزة still agrees. No other words needed changing.
- The English strings (factsd/demoNgo configs) are unchanged.
- No other occurrence of الحالة in .ts/.tsx/.js/.mjs outside node_modules/.next (checked with grep).
- The bell UI does not re-render these keys on the client. Existing stored notifications keep the old wording, and only new sends use the new text.

## 2. Board column preview

`components/dashboard/PipelineBoard.tsx:15` sets `COLUMN_PREVIEW` from 5 to 8. The "Show {n} more" / "Show fewer" logic is unchanged and still computes `hidden` from the same constant.

## 3. Client logo

No new file path was provided, so I skipped this. `public/brand/facts-logo.svg` is unchanged.

## Checks

- `npm run lint`: exit 0. There are 0 errors and 2 warnings, both already present in `app/_lib/server/submissionOneDriveSyncServer.ts`: unused `buildFileDrivePath` (214) and `onedriveFilename` (484).
- `npx tsc --noEmit`: exit 0, no output.
- `npm run build`: exit 0. All routes compiled.

## Not verified

- I did not send a real notification or email. Wording was checked only in the source.
- I did not view the board in a browser at 8 cards, so column height and scroll on small screens are unchecked.

## Diff

```diff
diff --git a/app/_lib/i18n/ar.ts b/app/_lib/i18n/ar.ts
index 252c6b9..12cd5fe 100644
--- a/app/_lib/i18n/ar.ts
+++ b/app/_lib/i18n/ar.ts
@@ -672,13 +672,13 @@ export const arLabels: Partial<OrgLabels> = {
     bellAriaLabel: "الإشعارات",
     emptyState: "لا توجد إشعارات بعد",
     markAllRead: "تعليم الكل كمقروء",
-    assignedTitle: "تم إسناد حالة",
-    assignedBody: "تم تعيينك على الحالة {ref}.",
-    designedTitle: "حالة جاهزة للنشر",
-    designedBody: "الحالة {ref} جاهزة للنشر.",
-    emailSubjectAssigned: "تم تعيينك على الحالة {ref}",
-    emailSubjectDesigned: "الحالة {ref} جاهزة للنشر",
-    emailViewCase: "عرض الحالة",
+    assignedTitle: "تم إسناد مادة",
+    assignedBody: "تم تعيينك على المادة {ref}.",
+    designedTitle: "مادة جاهزة للنشر",
+    designedBody: "المادة {ref} جاهزة للنشر.",
+    emailSubjectAssigned: "تم تعيينك على المادة {ref}",
+    emailSubjectDesigned: "المادة {ref} جاهزة للنشر",
+    emailViewCase: "عرض المادة",
     emailFooter: "Secure Desk — غرفة أخبار Sudan Facts",
     byActor: "بواسطة:",
     relativeTimeJustNow: "الآن",
diff --git a/components/dashboard/PipelineBoard.tsx b/components/dashboard/PipelineBoard.tsx
index 8120ad5..0bf2a7d 100644
--- a/components/dashboard/PipelineBoard.tsx
+++ b/components/dashboard/PipelineBoard.tsx
@@ -12,7 +12,7 @@ import { LockIcon } from "@/components/items/DeskIcons";
 export type BoardFilter = "all" | "needs_lead" | "mine";
 
 /** Cards shown per column before "Show N more". */
-const COLUMN_PREVIEW = 5;
+const COLUMN_PREVIEW = 8;
 
 export function boardFilterFromParam(raw: string | null): BoardFilter {
   if (raw === "needs_lead") return "needs_lead";
```

## Build output (tail)
```
┌ ○ /
├ ○ /_not-found
├ ƒ /api/admin/debug/auth-check
├ ƒ /api/admin/onedrive/push-submission
├ ƒ /api/admin/onedrive/test
├ ƒ /api/admin/submissions/[id]/assign-owner
├ ƒ /api/admin/submissions/[id]/attachments/[attachmentId]/download
├ ƒ /api/admin/submissions/[id]/audit
├ ƒ /api/admin/submissions/[id]/decrypt
├ ƒ /api/admin/submissions/[id]/delete
├ ƒ /api/admin/submissions/[id]/due-date
├ ƒ /api/admin/submissions/[id]/export-docx
├ ƒ /api/admin/submissions/[id]/export-onedrive
├ ƒ /api/admin/submissions/[id]/export-package-preview
├ ƒ /api/admin/submissions/[id]/priority
├ ƒ /api/admin/submissions/[id]/refresh-onedrive-docx
├ ƒ /api/admin/submissions/[id]/reviewer-action
├ ƒ /api/admin/submissions/[id]/workflow-status
├ ƒ /api/integrations/onedrive/callback
├ ƒ /api/integrations/onedrive/connect
├ ƒ /api/integrations/onedrive/status
├ ƒ /api/integrations/onedrive/upload
├ ƒ /api/me
├ ƒ /api/notifications/mark-read
├ ƒ /api/workspace/users
├ ○ /dashboard
├ ○ /dashboard/assignments
├ ○ /dashboard/my-queue
├ ○ /login
├ ○ /settings
├ ○ /sudanfacts
├ ○ /sudanfacts/assignments
├ ○ /sudanfacts/my-queue
└ ○ /sudanfacts/settings


○  (Static)   prerendered as static content
ƒ  (Dynamic)  server-rendered on demand

build exit 0
```
