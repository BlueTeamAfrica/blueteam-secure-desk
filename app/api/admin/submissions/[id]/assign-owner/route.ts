import { NextRequest, NextResponse, after } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { normalizeWorkspaceRole } from "@/app/_lib/rbac";
import { canAssignItem } from "@/app/_lib/workflow/permissions";
import { requireActiveAdmin } from "@/app/_lib/server/adminApiAuth";
import { getAdminAuth, getAdminFirestore } from "@/app/_lib/server/firebaseAdmin";
import { logSubmissionAudit } from "@/app/_lib/server/logSubmissionAudit";
import { assertWorkspaceRole, jsonForbidden } from "@/app/_lib/server/submissionCaseAccess";
import { fetchWorkspaceRole } from "@/app/_lib/server/workspaceRole";
import { isWorkspaceUserActive, type WorkspaceUserProfile } from "@/app/_lib/workspace/userProfile";
import { refreshSubmissionDocxInOneDrive } from "@/app/_lib/server/submissionOneDriveSyncServer";
import { notifyAssignment } from "@/app/_lib/server/notifications";
import { resolveCaseTitleServer } from "@/app/_lib/server/caseTitleServer";
import { referenceFromId, normalizeSubmissionToCase } from "@/app/_lib/caseWorkspaceModel";

type RouteParams = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: RouteParams) {
  try {
    const auth = await requireActiveAdmin(request);
    if (!auth.ok) return auth.response;
    const { admin } = auth;

    const role = await fetchWorkspaceRole(admin.uid);
    const roleDenied = assertWorkspaceRole(role);
    if (roleDenied) return roleDenied;
    if (!canAssignItem(role)) {
      return jsonForbidden();
    }

    const { id } = await context.params;
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (typeof body !== "object" || body === null || !("assigneeUid" in body)) {
      return NextResponse.json({ error: "Missing assigneeUid" }, { status: 400 });
    }
    const assigneeUid = (body as { assigneeUid: unknown }).assigneeUid;
    if (typeof assigneeUid !== "string" || assigneeUid.trim().length === 0) {
      return NextResponse.json({ error: "Invalid assigneeUid" }, { status: 400 });
    }
    const uid = assigneeUid.trim();

    const db = getAdminFirestore();
    const subRef = db.collection("submissions").doc(id);
    const subSnap = await subRef.get();
    if (!subSnap.exists) {
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    }

    const assigneeDoc = await db.collection("users").doc(uid).get();
    if (!assigneeDoc.exists) {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
    const assigneeData = assigneeDoc.data() as WorkspaceUserProfile;
    if (!isWorkspaceUserActive(assigneeData)) {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }
    const assigneeRole = normalizeWorkspaceRole(assigneeData.role);
    if (!assigneeRole) {
      return NextResponse.json({ error: "Invalid request." }, { status: 400 });
    }

    let displayName: string | null =
      typeof assigneeData.displayName === "string" && assigneeData.displayName.trim()
        ? assigneeData.displayName.trim()
        : null;
    let email: string | null =
      typeof assigneeData.email === "string" && assigneeData.email.trim()
        ? assigneeData.email.trim()
        : null;

    try {
      const u = await getAdminAuth().getUser(uid);
      if (!displayName && u.displayName) displayName = u.displayName;
      if (!email && u.email) email = u.email;
    } catch {
      /* Auth user may be missing; still use Firestore-derived label */
    }

    const assignedOwnerName = (displayName || email || uid).trim();

    await subRef.update({
      assignedOwnerId: uid,
      assignedOwnerName,
      assignedOwnerType: "person",
      updatedAt: FieldValue.serverTimestamp(),
    });

    try {
      await logSubmissionAudit({
        submissionId: id,
        adminUid: admin.uid,
        adminEmail: admin.adminEmail,
        action: "assign_owner",
        details: { assigneeUid: uid, assignedOwnerName },
      });
    } catch {
      /* audit failure must not block assignment */
    }

    // Notify the assignee — via after(); never blocks or fails the assignment response.
    // Always derive caseRef from the doc ID via referenceFromId — the mobile app never
    // writes a referenceCode field, so the Firestore field can contain the raw doc ID
    // (set by earlier pipeline versions). referenceFromId is the dashboard's canonical
    // source of truth for CASE-XXXXX format and is always consistent.
    const caseRef = referenceFromId(id);
    const workspaceCase = normalizeSubmissionToCase(id, subSnap.data() ?? {});
    // after(): runs once the response is sent, but Vercel keeps the function alive until it
    // finishes (waitUntil), so the bell write and email can no longer be cut off by a freeze.
    after(async () => {
      console.log("[assign-owner] notifyAssignment start path=notifications/{uid}/items");
      try {
        // Story title, decrypted server-side like the case page; null ⇒ the case reference is shown.
        const caseTitle = resolveCaseTitleServer(workspaceCase);
        await notifyAssignment({ caseId: id, caseRef, caseTitle, assigneeUid: uid, actorUid: admin.uid, actorEmail: admin.adminEmail });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`[notifications] notifyAssignment failed message=${msg.replace(/[^\s@]+@[^\s@]+/g, "<redacted>")}`);
      }
    });

    // Refresh OneDrive DOCX with assignment changelog entry — fire-and-forget.
    void refreshSubmissionDocxInOneDrive(id, {
      uid: admin.uid,
      role: role ?? "admin",
      action: `assigned to ${assignedOwnerName}`,
    }).catch(() => { /* OneDrive refresh must never block assignment */ });

    return NextResponse.json({ ok: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    if (msg.includes("NOT_FOUND") || msg.includes("not-found")) {
      return NextResponse.json({ error: "Not found." }, { status: 404 });
    }
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
