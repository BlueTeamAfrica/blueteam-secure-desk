import "server-only";

import { FieldValue } from "firebase-admin/firestore";
import type { CaseStatus, SubmissionAttachment, WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
import { extractDecryptedFiling } from "@/app/_lib/decryptedSubmissionReadout";
import { getSubmissionDisplay } from "@/app/_lib/items/getSubmissionDisplay";
import { mapSubmissionToItem } from "@/app/_lib/items/mapSubmissionToItem";
import { oneDrivePathSegment, oneDriveStageFolderPath } from "@/app/_lib/integrations/oneDrivePaths";
import { getWorkspaceConfig } from "@/app/_lib/org/getWorkspaceConfig";
import { decryptEncryptedPayloadFieldToJson } from "@/app/_lib/server/decryptEncryptedPayload";
import { getAdminFirestore } from "@/app/_lib/server/firebaseAdmin";
import {
  asciiFallbackExportFilename,
  buildExportDocxFilename,
  buildSubmissionDocxBuffer,
} from "@/app/_lib/server/buildSubmissionDocx";
import { loadWorkspaceCaseForSubmission } from "@/app/_lib/server/submissionCaseAccess";
import { getSupabaseAdmin } from "@/app/_lib/server/supabaseAdmin";
import { getValidWorkspaceAccessToken } from "@/app/_lib/server/workspaceOneDriveToken";
import {
  type DriveItemDetails,
  graphCreateChildFolder,
  graphEnsureFolder,
  graphGetItemDetailsById,
  graphGetItemDetailsByPath,
  graphMoveItemToParent,
  graphUploadFileToFolder,
  oneDriveErrorType,
} from "@/app/_lib/server/workspaceOneDriveGraph";

// ─── Workspace locale for DOCX generation ───────────────────────────────────
// Server-side DOCX builds have no requesting-user browser context, so we use
// the workspace default locale. For factsd this is "ar"; demoNgo stays "en".
const WORKSPACE_DOCX_LOCALE = (getWorkspaceConfig().locale || "en") as "en" | "ar";

// ─── Helpers ────────────────────────────────────────────────────────────────
//
// Layout in OneDrive (one folder per case, always inside its current stage folder):
//
//   <root>/<stage>/<case folder>/
//     <Title>.docx        ← metadata summary, regenerated on moves and refreshes
//     <attachment files>  ← every reporter attachment, uploaded once when the folder is created
//
// The case folder's driveItem ID is stored on the submission as `onedriveItemId`, its name as
// `onedriveFilename`, the DOCX name as `onedriveDocxFilename`. A stage move is ONE Graph PATCH of
// the folder's parentReference, so everything inside moves with it.

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** Firestore field holding a short-lived "creating the case folder" claim (epoch ms). */
const FOLDER_LOCK_FIELD = "onedriveFolderLockUntil";
const FOLDER_LOCK_MS = 90_000;

/** True when the workspace OneDrive integration is configured and enabled. */
function isOneDriveEnabled(): boolean {
  const cfg = getWorkspaceConfig().integrations;
  return cfg.exportProvider === "oneDrive" || (cfg.oneDrive?.enabled === true);
}

/** Every stage that has a folder, in workflow order. */
function allStages(): CaseStatus[] {
  const map = getWorkspaceConfig().integrations.oneDrive?.stageFolderMap ?? {};
  return Object.keys(map) as CaseStatus[];
}

function uniqueStages(list: Array<CaseStatus | null | undefined>): CaseStatus[] {
  return [...new Set(list.filter((s): s is CaseStatus => !!s))];
}

function decryptFiling(workspaceCase: WorkspaceCase): ReturnType<typeof extractDecryptedFiling> | undefined {
  const enc = workspaceCase.encryptedPayload?.trim();
  if (!enc) return undefined;
  try {
    return extractDecryptedFiling(decryptEncryptedPayloadFieldToJson(enc));
  } catch {
    return undefined;
  }
}

/**
 * Derive the OneDrive case folder name for a submission.
 *
 * Priority:
 *  1. Decrypted report title (server-side decrypt, most descriptive)
 *  2. Case reference code (always available without decryption)
 *  3. `case-{last6chars}` fallback
 */
function buildFolderName(
  submissionId: string,
  display: ReturnType<typeof getSubmissionDisplay>,
  decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined,
): string {
  const title = decryptedFiling?.title?.trim();
  if (title) return oneDrivePathSegment(title, { maxLen: 60, fallback: "case" });
  const ref = display.displayRef?.trim();
  return ref && ref.length > 0 ? oneDrivePathSegment(ref, { maxLen: 60, fallback: "case" }) : `case-${submissionId.slice(-6)}`;
}

/**
 * Download attachment bytes from Supabase Storage.
 * Returns null if the download fails (e.g. file deleted, Supabase unavailable).
 */
async function downloadAttachmentFromSupabase(storagePath: string): Promise<Uint8Array | null> {
  try {
    const { client, bucket } = getSupabaseAdmin();
    const { data, error } = await client.storage.from(bucket).download(storagePath);
    if (error || !data) return null;
    const ab = await data.arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    return null;
  }
}

function attachmentsFor(
  workspaceCase: WorkspaceCase,
  decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined,
): SubmissionAttachment[] {
  // Prefer decrypted filing attachments (most complete); fall back to Firestore-level.
  return (decryptedFiling?.attachments?.length ?? 0) > 0
    ? (decryptedFiling?.attachments ?? [])
    : (workspaceCase.attachments ?? []);
}

/**
 * Upload ALL attachments into the case folder (addressed by folder ID).
 * Skips attachments that fail to download or have no storagePath.
 * Returns the count of successfully uploaded attachments.
 */
async function uploadAttachmentsIntoFolder(args: {
  accessToken: string;
  folderId: string;
  attachments: SubmissionAttachment[];
}): Promise<number> {
  let uploaded = 0;
  for (const att of args.attachments) {
    if (!att.storagePath?.trim()) continue;
    // Original filename; sanitised for OneDrive only.
    const filename = oneDrivePathSegment(att.name || att.id || "attachment", { maxLen: 120, fallback: "attachment" });
    const bytes = await downloadAttachmentFromSupabase(att.storagePath);
    if (!bytes) continue; // download failed — skip silently
    try {
      await graphUploadFileToFolder({
        accessToken: args.accessToken,
        folderId: args.folderId,
        filename,
        bytes,
        mimeType: att.mimeType ?? "application/octet-stream",
      });
      uploaded++;
    } catch {
      /* skip this file; the rest still upload */
    }
  }
  return uploaded;
}

/**
 * (Re)generate the metadata DOCX and write it into the case folder, by folder ID.
 * Always the same filename (stored `onedriveDocxFilename` when present), so it is overwritten in
 * place and never duplicated. Returns the filename used.
 */
async function writeCaseDocx(args: {
  accessToken: string;
  folderId: string;
  workspaceCase: WorkspaceCase;
  decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
  status: CaseStatus;
  lastChangedBy?: { uid: string; role: string; action: string };
}): Promise<string> {
  const submission = { ...args.workspaceCase, status: args.status };
  const display = getSubmissionDisplay({ submission, decryptedFiling: args.decryptedFiling });
  const item = mapSubmissionToItem({ submission, decryptedFiling: args.decryptedFiling });
  const docxFilename =
    args.workspaceCase.onedriveDocxFilename ||
    buildExportDocxFilename(display) ||
    asciiFallbackExportFilename(display);
  const buffer = await buildSubmissionDocxBuffer({
    submission,
    display,
    item,
    generatedAtIso: new Date().toISOString(),
    locale: WORKSPACE_DOCX_LOCALE,
    ...(args.lastChangedBy ? { lastChangedBy: args.lastChangedBy } : {}),
  });
  await graphUploadFileToFolder({
    accessToken: args.accessToken,
    folderId: args.folderId,
    filename: docxFilename,
    bytes: new Uint8Array(buffer),
    mimeType: DOCX_MIME,
  });
  return docxFilename;
}

/** ID of the stage folder "<root>/<stage>", created when missing. */
async function stageFolderId(accessToken: string, status: CaseStatus): Promise<string> {
  const folder = await graphEnsureFolder({ accessToken, folderPath: oneDriveStageFolderPath(status) });
  return folder.id;
}

/**
 * Find the existing case folder:
 *  1. by the stored driveItem ID (works even if someone renamed or moved it);
 *  2. else by its expected path — the stored folder name inside each stage folder, the most
 *     likely stages first.
 * Returns null only when it really isn't there (deleted, or never created). Transient Graph
 * errors throw instead, so they never cause a duplicate folder.
 */
async function findCaseFolder(
  accessToken: string,
  workspaceCase: WorkspaceCase,
  likelyStages: CaseStatus[],
): Promise<DriveItemDetails | null> {
  if (workspaceCase.onedriveItemId) {
    const byId = await graphGetItemDetailsById({ accessToken, itemId: workspaceCase.onedriveItemId });
    if (byId?.isFolder) return byId;
  }
  const name = workspaceCase.onedriveFilename?.trim();
  // Legacy exports stored a bare .docx (no case folder) — nothing to find by path.
  if (!name || name.toLowerCase().endsWith(".docx")) return null;
  const segment = oneDrivePathSegment(name, { maxLen: 60, fallback: "case" });
  for (const stage of uniqueStages([...likelyStages, ...allStages()])) {
    const hit = await graphGetItemDetailsByPath({
      accessToken,
      drivePath: `${oneDriveStageFolderPath(stage)}/${segment}`,
    });
    if (hit?.isFolder) return hit;
  }
  return null;
}

/** Claims the right to create this case's folder (Firestore transaction). */
async function claimFolderCreation(submissionId: string): Promise<boolean> {
  const db = getAdminFirestore();
  const ref = db.collection("submissions").doc(submissionId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const until = snap.get(FOLDER_LOCK_FIELD);
    if (typeof until === "number" && until > Date.now()) return false;
    tx.update(ref, { [FOLDER_LOCK_FIELD]: Date.now() + FOLDER_LOCK_MS });
    return true;
  });
}

async function releaseFolderClaim(submissionId: string): Promise<void> {
  try {
    await getAdminFirestore()
      .collection("submissions")
      .doc(submissionId)
      .update({ [FOLDER_LOCK_FIELD]: FieldValue.delete() });
  } catch {
    /* lock expires on its own */
  }
}

class CaseFolderBusyError extends Error {
  constructor() {
    super("Another request is creating this case's OneDrive folder. Try again in a moment.");
    this.name = "CaseFolderBusyError";
  }
}

/**
 * Returns the case's ONE folder, creating it (with the DOCX and every attachment) only when it
 * cannot be found. Creation is guarded by a Firestore claim so two concurrent requests never
 * create two folders: the loser waits for the winner's folder ID and uses that.
 * New folders go into the stage the case is in NOW (re-read from Firestore).
 */
async function ensureCaseFolder(args: {
  accessToken: string;
  submissionId: string;
  likelyStages: CaseStatus[];
}): Promise<{ folder: DriveItemDetails; created: boolean }> {
  const { accessToken, submissionId } = args;
  const initial = await loadWorkspaceCaseForSubmission(submissionId);
  if (!initial) throw new Error("Submission not found.");

  const found = await findCaseFolder(accessToken, initial, args.likelyStages);
  if (found) return { folder: found, created: false };

  if (!(await claimFolderCreation(submissionId))) {
    // Someone else is creating it: wait for their folder ID (up to ~12 s).
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const latest = await loadWorkspaceCaseForSubmission(submissionId);
      if (latest?.onedriveItemId && latest.onedriveItemId !== initial.onedriveItemId) {
        const theirs = await findCaseFolder(accessToken, latest, args.likelyStages);
        if (theirs) return { folder: theirs, created: false };
      }
    }
    throw new CaseFolderBusyError();
  }

  try {
    // Re-read under the claim: a concurrent request may have finished just before we claimed.
    const wc = (await loadWorkspaceCaseForSubmission(submissionId)) ?? initial;
    if (wc.onedriveItemId !== initial.onedriveItemId) {
      const theirs = await findCaseFolder(accessToken, wc, args.likelyStages);
      if (theirs) {
        await releaseFolderClaim(submissionId);
        return { folder: theirs, created: false };
      }
    }

    const decryptedFiling = decryptFiling(wc);
    const display = getSubmissionDisplay({ submission: wc, decryptedFiling });
    const parentId = await stageFolderId(accessToken, wc.status);
    // conflictBehavior "rename": a same-named folder (another case with the same title) is never
    // reused or overwritten — this case gets "name 1".
    const folder = await graphCreateChildFolder({
      accessToken,
      parentId,
      name: buildFolderName(submissionId, display, decryptedFiling),
    });
    const docxFilename = await writeCaseDocx({
      accessToken,
      folderId: folder.id,
      workspaceCase: { ...wc, onedriveDocxFilename: null },
      decryptedFiling,
      status: wc.status,
    });
    await uploadAttachmentsIntoFolder({
      accessToken,
      folderId: folder.id,
      attachments: attachmentsFor(wc, decryptedFiling),
    });

    await getAdminFirestore()
      .collection("submissions")
      .doc(submissionId)
      .update({
        onedriveItemId: folder.id,
        onedriveWebUrl: folder.webUrl ?? null,
        onedriveFilename: folder.name,
        onedriveDocxFilename: docxFilename,
        onedriveLastSyncedAt: FieldValue.serverTimestamp(),
        [FOLDER_LOCK_FIELD]: FieldValue.delete(),
      });
    return { folder: { ...folder, parentId: folder.parentId ?? parentId }, created: true };
  } catch (e) {
    await releaseFolderClaim(submissionId);
    throw e;
  }
}

/**
 * Puts the case folder into the stage folder of the case's CURRENT status, with single PATCH
 * moves. Re-reads the status after each move, so if two stage changes race, the folder ends in
 * the stage of the last change ("last stage wins"). Returns the folder and whether it moved.
 */
async function placeFolderInCurrentStage(args: {
  accessToken: string;
  submissionId: string;
  folder: DriveItemDetails;
  fallbackStatus: CaseStatus;
}): Promise<{ folder: DriveItemDetails; moved: boolean; status: CaseStatus }> {
  let folder = args.folder;
  let moved = false;
  let status = args.fallbackStatus;
  for (let i = 0; i < 3; i++) {
    const latest = await loadWorkspaceCaseForSubmission(args.submissionId);
    status = latest?.status ?? args.fallbackStatus;
    const parentId = await stageFolderId(args.accessToken, status);
    if (folder.parentId === parentId) break;
    folder = await graphMoveItemToParent({
      accessToken: args.accessToken,
      itemId: folder.id,
      newParentId: parentId,
      currentName: folder.name,
    });
    if (!folder.parentId) folder = { ...folder, parentId };
    moved = true;
  }
  return { folder, moved, status };
}

function safeReason(e: unknown, fallback: string): string {
  if (e instanceof CaseFolderBusyError) return e.message;
  if (e instanceof Error && e.name === "GraphRequestError") return e.message; // status + code only
  return fallback;
}

// ─── Public API ─────────────────────────────────────────────────────────────

export type OneDriveSyncResult =
  | { ok: true; action: "uploaded" | "moved" | "skipped"; webUrl: string | null }
  | { ok: false; reason: string };

/**
 * Push a new submission to OneDrive: creates its case folder in the current stage with the
 * metadata DOCX and all attachments.
 *
 * - If already synced (onedriveItemId set), skips unless `force: true`. This is called for every
 *   case on each board load, so the skip must stay cheap (no Graph call).
 * - With `force`, re-uploads the DOCX and attachments into the EXISTING case folder (found by ID
 *   or path); a folder is only created when none exists.
 */
export async function pushSubmissionToOneDrive(
  submissionId: string,
  opts: { force?: boolean } = {},
): Promise<OneDriveSyncResult> {
  if (!isOneDriveEnabled()) {
    return { ok: false, reason: "OneDrive integration is not enabled for this workspace." };
  }
  const accessToken = await getValidWorkspaceAccessToken();
  if (!accessToken) {
    return { ok: false, reason: "OneDrive is not connected. Connect it in workspace settings." };
  }
  const workspaceCase = await loadWorkspaceCaseForSubmission(submissionId);
  if (!workspaceCase) return { ok: false, reason: "Submission not found." };

  if (workspaceCase.onedriveItemId && !opts.force) {
    return { ok: true, action: "skipped", webUrl: workspaceCase.onedriveWebUrl };
  }

  try {
    const { folder, created } = await ensureCaseFolder({
      accessToken,
      submissionId,
      likelyStages: [workspaceCase.status],
    });
    if (!created) {
      const wc = (await loadWorkspaceCaseForSubmission(submissionId)) ?? workspaceCase;
      const decryptedFiling = decryptFiling(wc);
      const docxFilename = await writeCaseDocx({ accessToken, folderId: folder.id, workspaceCase: wc, decryptedFiling, status: wc.status });
      await uploadAttachmentsIntoFolder({ accessToken, folderId: folder.id, attachments: attachmentsFor(wc, decryptedFiling) });
      await getAdminFirestore().collection("submissions").doc(submissionId).update({
        onedriveItemId: folder.id,
        onedriveWebUrl: folder.webUrl ?? null,
        onedriveFilename: folder.name,
        onedriveDocxFilename: docxFilename,
        onedriveLastSyncedAt: FieldValue.serverTimestamp(),
      });
    }
    console.log(`[onedrive] push case=${submissionId} result=${created ? "created" : "updated"}`);
    return { ok: true, action: "uploaded", webUrl: folder.webUrl };
  } catch (e) {
    console.error(`[onedrive] push case=${submissionId} result=error type=${oneDriveErrorType(e)}`);
    return { ok: false, reason: safeReason(e, "OneDrive upload failed.") };
  }
}

/**
 * Refresh the metadata DOCX of a submission: overwrites the DOCX inside the EXISTING case folder
 * (found by stored ID, else by path). Never creates a second folder; creates one (with all files)
 * only when the case has no folder at all. If the folder sits in the wrong stage it is moved to
 * the current one. Attachments are not re-uploaded (they don't change).
 */
export async function refreshSubmissionDocxInOneDrive(
  submissionId: string,
  lastChangedBy?: { uid: string; role: string; action: string },
): Promise<OneDriveSyncResult> {
  if (!isOneDriveEnabled()) {
    return { ok: false, reason: "OneDrive integration is not enabled for this workspace." };
  }
  const accessToken = await getValidWorkspaceAccessToken();
  if (!accessToken) return { ok: false, reason: "OneDrive is not connected." };

  const workspaceCase = await loadWorkspaceCaseForSubmission(submissionId);
  if (!workspaceCase) return { ok: false, reason: "Submission not found." };

  // Persist the change-log entry first so the regenerated DOCX includes it.
  if (lastChangedBy) {
    try {
      await getAdminFirestore()
        .collection("submissions")
        .doc(submissionId)
        .update({
          onedriveChangeLog: FieldValue.arrayUnion({
            action: lastChangedBy.action,
            uid: lastChangedBy.uid,
            role: lastChangedBy.role,
            ts: new Date().toISOString(),
          }),
        });
    } catch { /* non-fatal — DOCX refresh proceeds regardless */ }
  }

  try {
    const ensured = await ensureCaseFolder({ accessToken, submissionId, likelyStages: [workspaceCase.status] });
    if (ensured.created) {
      console.log(`[onedrive] refresh case=${submissionId} result=created`);
      return { ok: true, action: "uploaded", webUrl: ensured.folder.webUrl };
    }
    const placed = await placeFolderInCurrentStage({
      accessToken,
      submissionId,
      folder: ensured.folder,
      fallbackStatus: workspaceCase.status,
    });
    const wc = (await loadWorkspaceCaseForSubmission(submissionId)) ?? workspaceCase;
    const docxFilename = await writeCaseDocx({
      accessToken,
      folderId: placed.folder.id,
      workspaceCase: wc,
      decryptedFiling: decryptFiling(wc),
      status: placed.status,
      lastChangedBy,
    });
    await getAdminFirestore().collection("submissions").doc(submissionId).update({
      onedriveItemId: placed.folder.id,
      onedriveWebUrl: placed.folder.webUrl ?? wc.onedriveWebUrl ?? null,
      onedriveFilename: placed.folder.name || wc.onedriveFilename,
      onedriveDocxFilename: docxFilename,
      onedriveLastSyncedAt: FieldValue.serverTimestamp(),
    });
    console.log(`[onedrive] refresh case=${submissionId} result=${placed.moved ? "updated_and_moved" : "updated"}`);
    return { ok: true, action: "uploaded", webUrl: placed.folder.webUrl ?? wc.onedriveWebUrl };
  } catch (e) {
    console.error(`[onedrive] refresh case=${submissionId} result=error type=${oneDriveErrorType(e)}`);
    return { ok: false, reason: safeReason(e, "DOCX refresh failed.") };
  }
}

/**
 * Stage move: moves the case's ONE folder (DOCX + all attachments) into the stage folder for
 * `toStatus` with a single Graph PATCH (by stored item ID), then regenerates the DOCX inside it.
 *
 * - Folder missing (ID gone, deleted, never created): found by path, else re-created with all
 *   files directly in the target stage.
 * - Races: the final location follows the case's latest Firestore status (last stage wins); folder
 *   creation is claimed in Firestore so no duplicate folders are made.
 * - Logs exactly one line: case ID, from-stage, to-stage, result (and error type). No titles or
 *   file names.
 */
export async function moveSubmissionToStageInOneDrive(
  submissionId: string,
  toStatus: CaseStatus,
  actor: { uid: string; role: string },
  fromStatus?: CaseStatus,
): Promise<OneDriveSyncResult> {
  const log = (result: string, type?: string) =>
    (result === "error" ? console.error : console.log)(
      `[onedrive] move case=${submissionId} from=${fromStatus ?? "unknown"} to=${toStatus} result=${result}${type ? ` type=${type}` : ""}`,
    );

  if (!isOneDriveEnabled()) {
    log("skipped", "not_enabled");
    return { ok: false, reason: "OneDrive integration is not enabled for this workspace." };
  }
  const accessToken = await getValidWorkspaceAccessToken();
  if (!accessToken) {
    log("skipped", "not_connected");
    return { ok: false, reason: "OneDrive is not connected." };
  }

  try {
    const ensured = await ensureCaseFolder({
      accessToken,
      submissionId,
      likelyStages: uniqueStages([fromStatus, toStatus]),
    });
    const placed = await placeFolderInCurrentStage({
      accessToken,
      submissionId,
      folder: ensured.folder,
      fallbackStatus: toStatus,
    });

    const actionLabel = `moved to ${placed.status}`;
    const wc = await loadWorkspaceCaseForSubmission(submissionId);
    if (!wc) throw new Error("Submission not found.");
    const patch: Record<string, unknown> = {
      onedriveItemId: placed.folder.id,
      onedriveWebUrl: placed.folder.webUrl ?? wc.onedriveWebUrl ?? null,
      onedriveFilename: placed.folder.name || wc.onedriveFilename,
      onedriveLastSyncedAt: FieldValue.serverTimestamp(),
      onedriveChangeLog: FieldValue.arrayUnion({
        action: actionLabel,
        uid: actor.uid,
        role: actor.role,
        ts: new Date().toISOString(),
      }),
    };
    if (!ensured.created) {
      // Regenerate the DOCX in place so it shows the new stage (same filename → overwritten).
      patch.onedriveDocxFilename = await writeCaseDocx({
        accessToken,
        folderId: placed.folder.id,
        workspaceCase: wc,
        decryptedFiling: decryptFiling(wc),
        status: placed.status,
        lastChangedBy: { uid: actor.uid, role: actor.role, action: actionLabel },
      });
    }
    await getAdminFirestore().collection("submissions").doc(submissionId).update(patch);

    log(ensured.created ? "recreated" : placed.moved ? "moved" : "already_there");
    return {
      ok: true,
      action: ensured.created ? "uploaded" : "moved",
      webUrl: placed.folder.webUrl ?? wc.onedriveWebUrl,
    };
  } catch (e) {
    log("error", e instanceof CaseFolderBusyError ? "create_in_progress" : oneDriveErrorType(e));
    return { ok: false, reason: safeReason(e, "OneDrive move failed.") };
  }
}
