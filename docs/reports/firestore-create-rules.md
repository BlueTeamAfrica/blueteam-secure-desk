# Firestore create rule for /submissions: field validation only

Date: 2026-12-01. Branch `fix/firestore-create-rules` (from main @ 749973a). Nothing deployed, merged, or read from or written to production.

## Status

| Step | Result |
|---|---|
| 1. Compare with deployed rules / save `firestore.rules.previous` | **Done.** The console text you pasted is **byte-identical** to `firestore.rules` on main @ 749973a (`diff` exit 0, also with `-w`). It's saved as `firestore.rules.previous`. Rollback: `cp firestore.rules.previous firestore.rules && firebase deploy --only firestore:rules --project sudanfcts-reporting` (or deploy from main, which has the same text). |
| 2. New create rule | Done (`firestore.rules`). Only the `create` line of `/submissions/{doc}` changed. read/update/delete and every other match are unchanged. |
| 3. Emulator tests | **45/45 pass** (`npm run test:rules`, Firestore emulator, OpenJDK 25, firebase-tools 15.33.0, offline project `demo-secure-desk-rules`). Includes 4 tests that send the app's exact REST request. |
| 4. Deploy command | `firebase deploy --only firestore:rules --project sudanfcts-reporting`. Not run. |

## The rule

Valid create = all of:
- `keys().hasOnly(F)` and `keys().hasAll(F)`, where F is the 18 fields below. This automatically rejects caseStatus, lead/assignee, priority, due, OneDrive, notification and audit fields.
- `clientSubmissionId`, `attemptId`, `itemId`: string, 1–128 chars (the app uses a random id and `${id}-${Date.now()}`).
- `workflowStatus` in `draft|ready|queued` (the app's `ReportStatus` type, `drafts.ts:22`).
- `encryptedPayload`: string, 1–1,000,000 chars. The app has no title/body length limit, so this is set to just under Firestore's 1 MiB document limit.
- `attachments`: list, at most 100. The app has **no** attachment-count limit (only 20 MB per file). Rules can't iterate a list, so list elements aren't validated.
- `uploadedAt`: timestamp. It's the client clock, not `serverTimestamp`, so it **can't** be compared to `request.time` without rejecting phones with a wrong clock.
- `createdAt`, `updatedAt`: string, 1–64 chars (client ISO strings).
- Initial values fixed: `payloadVersion == 2`, `status == 'received'`, `processingStatus == 'new'`, `reviewedAt == null`, `reviewerNote == ''`.
- `reporterName`: 1–500 chars (the app refuses to send without a name, `drafts.ts:563-567`). `reporterRegion`, `reporterPhone`, `reporterAlias`: 0–500 chars.
- No auth check (decision from you: the app has no Firebase Auth).

## Source of the field list (secure-reporter-app)

`src/lib/submissions.ts:78-100`, an unauthenticated REST `createDocument` with `documentId=<submissionId>`. `git diff ec1dca4 origin/release/reporter-build` over `src/lib/submissions.ts`, `src/state/reporterProfile.ts`, `src/state/drafts.ts`, `src/lib/crypto`, `src/state/submissionIds.ts` and `src/lib/attachments` is **empty**. So build 1.0.0 (2) and release/reporter-build send the identical payload, and one test payload covers both.

| Field | Type | App value |
|---|---|---|
| clientSubmissionId, attemptId, itemId | string | ids |
| workflowStatus | string | report.status |
| encryptedPayload | string | ciphertext |
| attachments | array<map{id,name,mimeType,size:int,storagePath,uploadedAt:timestamp}> | may be empty |
| uploadedAt | timestamp | client `new Date()` |
| createdAt, updatedAt | string | ISO |
| payloadVersion | int | 2 |
| status / processingStatus | string | "received" / "new" |
| reviewedAt | null | null |
| reviewerNote | string | "" |
| reporterName/Region/Phone/Alias | string | profile |

## Can it break either build?

From reading the code: **no**, for any payload the app can produce, as long as the reporter's profile strings are ≤ 500 chars, the item has ≤ 100 attachments, and the ciphertext is under ~1 MB (above that Firestore already refuses the document today). Retries: the app re-sends with the same document id. A valid re-send passes the create rule and gets 409 ALREADY_EXISTS as before, which the app counts as received (`firestoreReceipt.ts`). Confirmed on the emulator: the app's exact unauthenticated REST create returns 200 with and without attachments; a re-send with the same id returns 409; a forged `caseStatus` returns 403.

If a send is ever refused (403), the item stays on the phone marked failed (`drafts.ts:665-690`), and partial Supabase uploads are rolled back. Nothing is lost, but it won't arrive until the rule or the app changes.

## Tests (run: 45 pass, 0 fail)

`tests/firestore-rules/submissions.test.mjs`, node:test + `@firebase/rules-unit-testing` (added as devDependency), emulator project `demo-secure-desk-rules` (offline demo project, never production).

- Succeeds unauthenticated: exact app payload; empty attachments; empty optional profile strings; each workflowStatus; payload at the limits (100 attachments, 500-char name, 800 kB ciphertext).
- Rejected: extra field; missing field; wrong status / processingStatus / workflowStatus / payloadVersion / reviewedAt / reviewerNote; 15 admin/workflow fields (caseStatus, lead, leadUid, assignee, assignedTo, assigneeUid, priority, dueAt, dueDate, oneDriveFolderId, onedrive, notifiedAt, notification, audit, auditLog); encryptedPayload over 1,000,000 or empty; attachments over 100 or not a list; oversized id/date/name/phone; empty reporterName; wrong types; SDK overwrite of an existing doc.
- App REST path (`fetch` to the emulator, no Authorization header, body built like `submissions.ts:78-100`): 200 with one attachment; 200 with none; 200 then 409 on re-send; 403 with a forged `caseStatus`.
- Unchanged: active admin reads and updates; inactive admin denied; signed-in non-admin denied; unauthenticated read/update denied; delete denied for everyone.

Run output (summary): `ℹ tests 45 · ℹ pass 45 · ℹ fail 0 · Script exited successfully (code 0)`. Groups: app payload 5/5, rejected 32/32, app REST request 4/4, read/update/delete unchanged 5/5.

Script fix: the first run failed with `Cannot find module .../tests/firestore-rules` (node 24 `--test` doesn't take a folder), so `test:rules` now uses the glob `'tests/firestore-rules/*.test.mjs'`. Needs Java 11+ on PATH.

## Files changed

`firestore.rules` (create rule + helper functions), `tests/firestore-rules/submissions.test.mjs` (new), `package.json` (`test:rules` script, devDependency `@firebase/rules-unit-testing`), `package-lock.json`, this report.

## Decisions for you

1. (Resolved: the deployed text was supplied, it's identical to main, and it's saved as `firestore.rules.previous`.)
2. Limits: 100 attachments and 500-char profile strings are my choices, because the app has no limits. Better: add matching limits in the app later (separate task) so the app refuses before the server does.
3. Flooding: this rule stops forged and oversized documents, but anyone with the API key (it ships in the APK) can still create valid-looking submissions. Only auth or App Check can fix that.

## Not verified

- That the console text is what's live right now. It was copied by you from the console, not read by me.
- Compilation by the production Firebase server. The emulator compiled and ran the rule; production compiles it again at deploy time.
- A real send from a phone after deploy. Recommended right after deploying: one test send from build 1.0.0 (2) with a photo, and check it reaches the desk.

## Earlier finding kept: Supabase `report-attachments`

The app uploads and rolls back with the anon key and no session, so the bucket allows anon INSERT and possibly anon DELETE. That's the same flooding exposure. If DELETE is allowed, anyone who knows a path can also delete files. Options: bucket file-size limit of 20 MB plus a MIME allowlist; an INSERT policy limited to the app's path pattern; deny anon DELETE/SELECT/UPDATE (accept orphan files on rollback); later, signed upload URLs from a Cloud Function. No Supabase changes made; policies not read.
