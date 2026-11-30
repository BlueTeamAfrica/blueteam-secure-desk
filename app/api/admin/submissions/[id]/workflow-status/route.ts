import { NextRequest, NextResponse, after } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import type { CaseStatus } from "@/app/_lib/caseWorkspaceModel";
import { normalizeCaseStatus } from "@/app/_lib/caseWorkspaceModel";
import type { WorkspaceUserContext } from "@/app/_lib/rbac";
import { canChangeWorkflowStatus } from "@/app/_lib/workflow/permissions";
import { requireActiveAdmin } from "@/app/_lib/server/adminApiAuth";
import { getAdminFirestore } from "@/app/_lib/server/firebaseAdmin";
import { logSubmissionAudit } from "@/app/_lib/server/logSubmissionAudit";
import {
  assertMayMutateSubmission,
  jsonForbidden,
  jsonNotFound,
  loadWorkspaceCaseForSubmission,
  workspaceUserContextFromAdmin,
} from "@/app/_lib/server/submissionCaseAccess";
import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
import { moveSubmissionToStageInOneDrive } from "@/app/_lib/server/submissionOneDriveSyncServer";
import { notifyStageDesigned } from "@/app/_lib/server/notifications";
import { resolveCaseTitleServer } from "@/app/_lib/server/caseTitleServer";

type RouteParams = { params: Promise<{ id: string }> };

const CASE_STATUS_SET = new Set<string>([
  "incoming",
  "raw",
  "first_edit",
  "second_edit",
  "in_review",
  "reviewed",
  "designed",
]);

function parseCaseStatusBody(v: unknown): CaseStatus | null {
  if (typeof v !== "string") return null;
  const t = v.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/_+/g, "_");
  if (!CASE_STATUS_SET.has(t)) return null;
  return t as CaseStatus;
}

/** `processingStatus` values that keep legacy readers / filters aligned with approved enum. */
const PROCESSING_FOR_CASE_STATUS: Record<CaseStatus, string> = {
  incoming: "incoming",
  raw: "raw",
  first_edit: "first_edit",
  second_edit: "second_edit",
  in_review: "in_review",
  reviewed: "reviewed",
  designed: "designed",
};

export async function POST(request: NextRequest, context: RouteParams) {
  try {
    const auth = await requireActiveAdmin(request);
    if (!auth.ok) return auth.response;
    const { admin } = auth;

    const role = await fetchWorkspaceRole(admin.uid);
    const mutateDenied = assertMayMutateSubmission(role);
    if (mutateDenied) return mutateDenied;
    if (!role) {
      return jsonForbidden();
    }

    const { id } = await context.params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (typeof body !== "object" || body === null || !("caseStatus" in body)) {
      return NextResponse.json({ error: "Missing caseStatus" }, { status: 400 });
    }
    const target = parseCaseStatusBody((body as { caseStatus: unknown }).caseStatus);
    if (!target) {
      return NextResponse.json({ error: "Invalid caseStatus" }, { status: 400 });
    }

    const workspaceCase = await loadWorkspaceCaseForSubmission(id);
    if (!workspaceCase) {
      return jsonNotFound();
    }

    const ctx: WorkspaceUserContext = await workspaceUserContextFromAdmin(admin);
    const processingStatus =
      typeof workspaceCase.processingStatus === "string" ? workspaceCase.processingStatus : null;
    const current = normalizeCaseStatus(workspaceCase.raw, processingStatus);

    if (!canChangeWorkflowStatus({ role, fromStatus: current, toStatus: target, workspaceCase, ctx })) {
      return jsonForbidden();
    }

    const db = getAdminFirestore();
    const subRef = db.collection("submissions").doc(id);

    const patch: Record<string, unknown> = {
      caseStatus: target,
      processingStatus: PROCESSING_FOR_CASE_STATUS[target],
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (target === "reviewed") {
      patch.resolvedAt = FieldValue.serverTimestamp();
    }
    if (target === "designed") {
      patch.archivedAt = FieldValue.serverTimestamp();
    }

    await subRef.update(patch);

    try {
      await logSubmissionAudit({
        submissionId: id,
        adminUid: admin.uid,
        adminEmail: admin.adminEmail,
        action: "update_case_status",
        details: { from: current, to: target },
      });
    } catch {
      /* audit failure must not block */
    }

    // Notify all eligible users when a case reaches the designed stage — via after(), never blocks the response.
    if (target === "designed") {
      const caseRef =
        typeof workspaceCase.referenceCode === "string" && workspaceCase.referenceCode.trim()
          ? workspaceCase.referenceCode.trim()
          : id;
      after(async () => {
        console.log("[workflow-status] notifyStageDesigned start");
        try {
          // Story title, decrypted server-side like the case page; null ⇒ the case reference is shown.
          const caseTitle = resolveCaseTitleServer(workspaceCase);
          await notifyStageDesigned({ caseId: id, caseRef, caseTitle, actorUid: admin.uid, actorEmail: admin.adminEmail });
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          console.error(`[notifications] notifyStageDesigned failed message=${msg.replace(/[^\s@]+@[^\s@]+/g, "<redacted>")}`);
        }
      });
    }

    // Mirror the stage change in OneDrive (move existing file, or upload fresh).
    // Failures here must never block the workflow response — OneDrive is auxiliary.
    let onedrive: { synced: boolean; action?: string; error?: string } = { synced: false };
    try {
      // The sync logs one line per move itself (case ID, from, to, result) — no titles or names.
      const syncResult = await moveSubmissionToStageInOneDrive(id, target, { uid: admin.uid, role: role! }, current);
      onedrive = syncResult.ok
        ? { synced: true, action: syncResult.action }
        : { synced: false, error: syncResult.reason };
    } catch {
      onedrive = { synced: false, error: "OneDrive move failed." };
      console.error(`[onedrive] move case=${id} from=${current} to=${target} result=error type=exception`);
    }

    return NextResponse.json({ ok: true, onedrive });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
