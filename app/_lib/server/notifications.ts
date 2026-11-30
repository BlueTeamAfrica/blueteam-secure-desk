import "server-only";

import { FieldValue } from "firebase-admin/firestore";
import { getAdminAuth, getAdminFirestore, getAdminProjectId } from "@/app/_lib/server/firebaseAdmin";
import { buildEmailHtml, sendEmail } from "@/app/_lib/server/sendEmail";
import {
  fillTemplateHtml,
  fillTemplateText,
  sanitizeNotificationTitle,
  truncateWithEllipsis,
} from "@/app/_lib/notificationText";
import { applyLocaleToLabels } from "@/app/_lib/i18n/applyLocaleToLabels";
import { getOrgLabels } from "@/app/_lib/org/getOrgLabels";
import {
  WORKSPACE_ROLES,
  allowedCaseStatusTargets,
  normalizeWorkspaceRole,
  type WorkspaceRole,
} from "@/app/_lib/rbac";
import { isWorkspaceUserActive, type WorkspaceUserProfile } from "@/app/_lib/workspace/userProfile";
import type { CaseStatus, WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";

export type NotificationType = "assigned" | "designed";

export type NotificationRecord = {
  type: NotificationType;
  caseId: string;
  caseRef: string;
  /** Sanitised story title; absent when unknown (the bell then shows caseRef). */
  caseTitle?: string;
  message: string;
  actorName: string | null;
  read: boolean;
  createdAt: unknown; // FieldValue.serverTimestamp() on write
};

const DASHBOARD_URL =
  (process.env.NEXT_PUBLIC_DASHBOARD_URL ?? "https://desk.blueteamafrica.com").replace(/\/$/, "");

/**
 * Returns notification labels always in Arabic — workspace language, not per-user locale.
 * Notifications must be readable by all Arabic-speaking recipients regardless of
 * whatever UI language a sender happened to have active at the time of the action.
 */
function getNotificationLabels() {
  const base = getOrgLabels();
  return applyLocaleToLabels(base, "ar").notificationLabels;
}

/** Returns roles that include `status` in their allowed target list (derived from RBAC, not hardcoded). */
function rolesThatCanTargetStatus(status: CaseStatus): WorkspaceRole[] {
  const dummy = {} as WorkspaceCase;
  const dummyCtx = { uid: "", email: null, displayName: null };
  return WORKSPACE_ROLES.filter((role) =>
    allowedCaseStatusTargets(role, status, dummy, dummyCtx).includes(status),
  );
}

/** Email subjects are capped at this many characters (code points), with "…". */
const SUBJECT_MAX_LEN = 70;

/**
 * Text for the {title} slot: the sanitised story title, else the case reference (as before).
 * The title is never logged.
 */
function titleVars(caseRef: string, caseTitle: string | null | undefined) {
  const title = sanitizeNotificationTitle(caseTitle);
  return { title: title ?? caseRef, ref: caseRef, storedTitle: title };
}

const BELL_PATH_PATTERN = "notifications/{uid}/items";

/** Never let an address slip into logs via a provider error message. */
function redact(text: string): string {
  return text.replace(/[^\s@<>"']+@[^\s@<>"']+/g, "<redacted>");
}

/** Extracts a Firestore/gRPC error code + message without dumping the whole error object. */
function describeError(e: unknown): { code: string; message: string } {
  const code =
    e && typeof e === "object" && "code" in e ? String((e as { code: unknown }).code) : "none";
  const message = e instanceof Error ? e.message : String(e);
  return { code, message: redact(message) };
}

function projectIdForLog(): string {
  try {
    return getAdminProjectId();
  } catch {
    return "uninitialised";
  }
}

/**
 * Writes one notification doc to notifications/{uid}/items/{auto-id}.
 * Never throws: logs success/failure (path pattern + project only, no IDs) and returns whether it worked.
 */
async function writeNotification(
  uid: string,
  record: Omit<NotificationRecord, "createdAt" | "read">,
): Promise<boolean> {
  try {
    const db = getAdminFirestore();
    await db
      .collection("notifications")
      .doc(uid)
      .collection("items")
      .add({ ...record, read: false, createdAt: FieldValue.serverTimestamp() });
    console.log(
      `[notifications] bell_write ok type=${record.type} path=${BELL_PATH_PATTERN} project=${projectIdForLog()}`,
    );
    return true;
  } catch (e) {
    const { code, message } = describeError(e);
    console.error(
      `[notifications] bell_write FAILED type=${record.type} path=${BELL_PATH_PATTERN} project=${projectIdForLog()} code=${code} message=${message}`,
    );
    return false;
  }
}

/** Sends one email and logs the outcome (never the address or content). Never throws. */
async function sendNotificationEmail(
  type: NotificationType,
  payload: Parameters<typeof sendEmail>[0] | null,
): Promise<void> {
  if (!payload) {
    console.warn(`[notifications] email SKIPPED type=${type} reason=no_recipient_email`);
    return;
  }
  try {
    const result = await sendEmail(payload);
    if (result.status === "sent") {
      console.log(`[notifications] email ok type=${type}`);
    } else {
      console.warn(`[notifications] email SKIPPED type=${type} reason=${result.reason}`);
    }
  } catch (e) {
    const { code, message } = describeError(e);
    console.error(`[notifications] email FAILED type=${type} code=${code} message=${message}`);
  }
}

/**
 * Resolves a display name for the actor who triggered a notification.
 * Firestore users/{uid}.displayName first, then the Firebase Auth displayName.
 * Never falls back to an email: the bell shows names only, so no name ⇒ null (no "By:" line).
 */
async function resolveActorName(uid: string): Promise<string | null> {
  const db = getAdminFirestore();
  try {
    const snap = await db.collection("users").doc(uid).get();
    if (snap.exists) {
      const data = snap.data() as WorkspaceUserProfile;
      if (typeof data.displayName === "string" && data.displayName.trim() && !data.displayName.includes("@")) {
        return data.displayName.trim();
      }
    }
  } catch { /* non-fatal */ }
  try {
    const u = await getAdminAuth().getUser(uid);
    if (u.displayName && u.displayName.trim() && !u.displayName.includes("@")) return u.displayName.trim();
  } catch { /* non-fatal */ }
  return null;
}

/**
 * Fetches all active workspace users from `users` collection.
 * Email comes from users/{uid}.email, falling back to the Firebase Auth record (same as assignment).
 */
async function fetchAllActiveUsers(): Promise<Array<{ uid: string; email: string | null; role: WorkspaceRole }>> {
  const db = getAdminFirestore();
  const snap = await db.collection("users").get();
  const results: Array<{ uid: string; email: string | null; role: WorkspaceRole }> = [];
  for (const doc of snap.docs) {
    const data = doc.data() as WorkspaceUserProfile;
    if (!isWorkspaceUserActive(data)) continue;
    const role = normalizeWorkspaceRole(data.role);
    if (!role) continue;
    const email =
      typeof data.email === "string" && data.email.trim() ? data.email.trim() : null;
    results.push({ uid: doc.id, email, role });
  }
  await Promise.all(
    results.map(async (r) => {
      if (r.email) return;
      try {
        const u = await getAdminAuth().getUser(r.uid);
        if (u.email) r.email = u.email;
      } catch (e) {
        const { code } = describeError(e);
        console.warn(`[notifications] auth_email_lookup FAILED code=${code}`);
      }
    }),
  );
  return results;
}

/**
 * Fetches email for a single UID — checks Firestore users/{uid}.email first,
 * then falls back to Firebase Auth record (same pattern as assign-owner route).
 */
async function fetchUserEmail(uid: string): Promise<string | null> {
  const db = getAdminFirestore();
  const snap = await db.collection("users").doc(uid).get();
  if (snap.exists) {
    const data = snap.data() as WorkspaceUserProfile;
    const email =
      typeof data.email === "string" && data.email.trim() ? data.email.trim() : null;
    if (email) return email;
  }
  // Firestore field missing or empty — try Firebase Auth record.
  try {
    const u = await getAdminAuth().getUser(uid);
    if (u.email) return u.email;
  } catch (e) {
    const { code } = describeError(e);
    console.warn(`[notifications] auth_email_lookup FAILED code=${code}`);
  }
  return null;
}

/**
 * Trigger 1: case assigned to a user.
 * Writes one in-app notification for the assignee and sends them an email.
 * Runs in the route's after() callback — errors are logged but never surface to the client.
 */
export async function notifyAssignment(opts: {
  caseId: string;
  caseRef: string;
  /** Story title resolved server-side (resolveCaseTitleServer); null/undefined ⇒ caseRef is shown. */
  caseTitle?: string | null;
  assigneeUid: string;
  /** Already-resolved email from the calling route — skips a second Firestore + Auth lookup. */
  assigneeEmail?: string | null;
  actorUid: string;
  /** Accepted for call-site compatibility; no longer used (actor shown by name only). */
  actorEmail?: string | null;
}): Promise<void> {
  const { caseId, caseRef, assigneeUid, assigneeEmail, actorUid } = opts;
  const nl = getNotificationLabels();
  const { storedTitle, ...vars } = titleVars(caseRef, opts.caseTitle);

  const message = fillTemplateText(nl.assignedBody, vars);
  const actorName = await resolveActorName(actorUid);

  // In-app bell and email are independent: a failed bell write no longer suppresses the email,
  // and each outcome is logged separately.
  await writeNotification(assigneeUid, {
    type: "assigned",
    caseId,
    caseRef,
    ...(storedTitle ? { caseTitle: storedTitle } : {}),
    message,
    actorName,
  });

  // Email — use caller-supplied email if already known; otherwise look it up.
  const email = assigneeEmail ?? await fetchUserEmail(assigneeUid);
  const ctaUrl = `${DASHBOARD_URL}/dashboard`;
  await sendNotificationEmail(
    "assigned",
    email
      ? {
          to: email,
          subject: truncateWithEllipsis(fillTemplateText(nl.emailSubjectAssigned, vars), SUBJECT_MAX_LEN),
          text: `${nl.assignedTitle}\n\n${fillTemplateText(nl.assignedBody, vars, { isolate: true })}\n\n${ctaUrl}\n\n${nl.emailFooter}`,
          html: buildEmailHtml({
            title: nl.assignedTitle,
            bodyHtml: fillTemplateHtml(nl.assignedBody, vars),
            ctaLabel: nl.emailViewCase,
            ctaUrl,
            footer: nl.emailFooter,
            dir: "rtl",
            lang: "ar",
          }),
        }
      : null,
  );
}

/**
 * Trigger 2: case moved to "designed" stage.
 * Notifies all active workspace users whose role can target the "designed" stage
 * (derived from allowedCaseStatusTargets — currently owner + admin).
 * Runs in the route's after() callback.
 */
export async function notifyStageDesigned(opts: {
  caseId: string;
  caseRef: string;
  /** Story title resolved server-side (resolveCaseTitleServer); null/undefined ⇒ caseRef is shown. */
  caseTitle?: string | null;
  actorUid: string;
  /** Accepted for call-site compatibility; no longer used (actor shown by name only). */
  actorEmail?: string | null;
}): Promise<void> {
  const { caseId, caseRef, actorUid } = opts;
  const nl = getNotificationLabels();
  const { storedTitle, ...vars } = titleVars(caseRef, opts.caseTitle);

  const eligibleRoles = new Set(rolesThatCanTargetStatus("designed"));
  const allUsers = await fetchAllActiveUsers();
  const recipients = allUsers.filter((u) => eligibleRoles.has(u.role));
  if (recipients.length === 0) {
    console.warn(
      `[notifications] designed ZERO_RECIPIENTS activeUsers=${allUsers.length} eligibleRoles=${[...eligibleRoles].join(",")} project=${projectIdForLog()}`,
    );
    return;
  }
  console.log(
    `[notifications] designed recipients=${recipients.length} withEmail=${recipients.filter((u) => u.email).length}`,
  );

  const message = fillTemplateText(nl.designedBody, vars);
  const subject = truncateWithEllipsis(fillTemplateText(nl.emailSubjectDesigned, vars), SUBJECT_MAX_LEN);
  const textBody = fillTemplateText(nl.designedBody, vars, { isolate: true });
  const actorName = await resolveActorName(actorUid);
  const ctaUrl = `${DASHBOARD_URL}/dashboard`;
  const html = buildEmailHtml({
    title: nl.designedTitle,
    bodyHtml: fillTemplateHtml(nl.designedBody, vars),
    ctaLabel: nl.emailViewCase,
    ctaUrl,
    footer: nl.emailFooter,
    dir: "rtl",
    lang: "ar",
  });

  await Promise.all(
    recipients.map(async (u) => {
      await writeNotification(u.uid, {
        type: "designed",
        caseId,
        caseRef,
        ...(storedTitle ? { caseTitle: storedTitle } : {}),
        message,
        actorName,
      });
      await sendNotificationEmail(
        "designed",
        u.email
          ? {
              to: u.email,
              subject,
              text: `${nl.designedTitle}\n\n${textBody}\n\n${ctaUrl}\n\n${nl.emailFooter}`,
              html,
            }
          : null,
      );
    }),
  );
}
