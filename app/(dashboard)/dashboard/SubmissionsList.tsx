"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  extractDecryptedFiling,
  payloadFingerprint,
  type CachedCaseFiling,
} from "@/app/_lib/decryptedSubmissionReadout";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { collection, onSnapshot } from "firebase/firestore";
import { db } from "@/app/_lib/firebase/firestore";
import { getFirebaseAuth } from "@/app/_lib/firebase/auth";
import { useAuth } from "@/app/_components/auth/AuthContext";
import { useCaseQueue } from "@/app/_components/dashboard/CaseQueueContext";
import { deskBasePathFor } from "@/app/_components/dashboard/Masthead";
import {
  normalizeSidebarView,
  normalizeSubmissionToCase,
  toCaseQueueSnapshot,
  type CaseStatus,
  type SidebarViewKey,
  type WorkspaceCase,
} from "@/app/_lib/caseWorkspaceModel";
import {
  allowedCaseStatusTargets,
  filterCasesVisibleToRole,
  isCaseAssignedToWorkspaceUser,
  mayAccessTeamInUi,
  mayAssignInUi,
  mayChangeCaseStatusInUi,
  mayChangePriorityScaffoldInUi,
  mayEditInternalNotesInUi,
  mayShowDecryptUi,
  type WorkspaceRole,
  type WorkspaceUserContext,
} from "@/app/_lib/rbac";
import { fetchSubmissionDocxDownload, triggerBrowserDownload } from "@/app/_lib/downloadSubmissionDocx";
import { canAssignItem, mayExportSubmissionDocx } from "@/app/_lib/workflow/permissions";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
import { filterItemsByView } from "@/app/_lib/items/filterItemsByView";
import { exportSubmissionToOneDrive } from "@/app/_lib/integrations/onedrive/client";
import { fillTemplate, nameFromEmail, nameInitial } from "@/app/_lib/i18n/format";
import { BoardHero, PipelineBoard, boardFilterFromParam } from "@/components/dashboard/PipelineBoard";
import { CasePage, type WorkspaceMemberRow } from "@/components/items/CasePage";

export type { WorkspaceMemberRow };

function errorFromBody(body: unknown): string | null {
  if (typeof body === "object" && body !== null && "error" in body) {
    const e = (body as { error: unknown }).error;
    if (typeof e === "string" && e.trim()) return e;
  }
  return null;
}

export function SubmissionsList({
  sessionReady,
  role,
}: {
  sessionReady: boolean;
  role: WorkspaceRole | null;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { labels } = useDashboardBranding();
  const ui = labels.deskUi;
  const basePath = deskBasePathFor(pathname);
  const view: SidebarViewKey = normalizeSidebarView(searchParams.get("view"));
  const boardFilter = boardFilterFromParam(searchParams.get("filter"));
  /** The case page is URL-driven: `?case=<submission id>` (plus `&assign=1` to open the lead picker). */
  const selectedId = searchParams.get("case");
  const assignRequested = searchParams.get("assign") === "1";
  const caseDataEnabled = sessionReady && role !== null && role !== "readonly";

  const [cases, setCases] = useState<WorkspaceCase[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [notePending, setNotePending] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteSavedTick, setNoteSavedTick] = useState(0);
  const [decryptError, setDecryptError] = useState<string | null>(null);
  const [filingByCaseId, setFilingByCaseId] = useState<Record<string, CachedCaseFiling>>({});
  const filingByCaseIdRef = useRef(filingByCaseId);
  filingByCaseIdRef.current = filingByCaseId;
  const [assignPanelOpen, setAssignPanelOpen] = useState(false);
  const [workspaceMembers, setWorkspaceMembers] = useState<WorkspaceMemberRow[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersError, setMembersError] = useState<string | null>(null);
  const [assigneeUidDraft, setAssigneeUidDraft] = useState("");
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [workflowBusy, setWorkflowBusy] = useState(false);
  const [workflowBusyId, setWorkflowBusyId] = useState<string | null>(null);
  const [workflowError, setWorkflowError] = useState<string | null>(null);
  const [workflowStatusDraft, setWorkflowStatusDraft] = useState<CaseStatus | null>(null);
  const [exportDocxBusy, setExportDocxBusy] = useState(false);
  const [exportDocxError, setExportDocxError] = useState<string | null>(null);
  const [exportOneDriveBusy, setExportOneDriveBusy] = useState(false);
  const [exportOneDriveError, setExportOneDriveError] = useState<string | null>(null);
  const [exportOneDriveDone, setExportOneDriveDone] = useState(false);
  const [refreshOneDriveBusy, setRefreshOneDriveBusy] = useState(false);
  const [refreshOneDriveError, setRefreshOneDriveError] = useState<string | null>(null);
  const [refreshOneDriveDone, setRefreshOneDriveDone] = useState(false);
  const prevSelectedId = useRef<string | null>(null);
  /** Case id the note draft was last seeded from (so a direct link seeds it once data arrives). */
  const noteSeededFor = useRef<string | null>(null);
  const { state: authState } = useAuth();
  const { setRows: setCaseQueueRows } = useCaseQueue();

  const fetchWithAuth = useCallback(
    async (url: string, init?: RequestInit): Promise<Response> => {
      const user = getFirebaseAuth().currentUser;
      if (!user) {
        throw new Error("No current user.");
      }

      const headers = new Headers(init?.headers ?? undefined);
      const run = async (forceRefresh: boolean) => {
        const token = await user.getIdToken(forceRefresh);
        headers.set("Authorization", `Bearer ${token}`);
        return await fetch(url, { ...init, headers });
      };

      let res = await run(false);
      if (res.status === 401) {
        res = await run(true);
        if (res.status === 401) {
          // Keep the user signed in; handle this failure inline for the specific feature.
          console.warn("auth session valid but API authorization failed");
        }
      }
      return res;
    },
    [],
  );

  const userCtx: WorkspaceUserContext | null = useMemo(() => {
    if (authState.status !== "signedInWorkspace") return null;
    const u = authState.user;
    return {
      uid: u.uid,
      email: u.email ?? null,
      displayName: u.displayName ?? null,
    };
  }, [authState]);

  const roleFilteredCases = useMemo(() => {
    if (!role || !userCtx) return [];
    return filterCasesVisibleToRole(role, cases, userCtx);
  }, [role, cases, userCtx]);

  /** Board chips reuse the old queue logic: "needs_lead" and "your queue" views. */
  const boardCases = useMemo(() => {
    if (boardFilter === "all") return roleFilteredCases;
    return filterItemsByView({
      submissions: roleFilteredCases,
      view: boardFilter === "needs_lead" ? "needs_lead" : "myQueue",
      role,
      userCtx,
      skipRoleVisibilityFilter: true,
    });
  }, [boardFilter, roleFilteredCases, role, userCtx]);

  const openCount = useMemo(
    () => roleFilteredCases.filter((c) => c.status !== "designed").length,
    [roleFilteredCases],
  );
  const incomingCount = useMemo(
    () => roleFilteredCases.filter((c) => c.status === "incoming").length,
    [roleFilteredCases],
  );

  const selectedCase = useMemo(() => {
    if (!selectedId) return null;
    return cases.find((x) => x.id === selectedId) ?? null;
  }, [selectedId, cases]);

  const allowedStatusTargets = useMemo((): CaseStatus[] => {
    if (!selectedCase || !role || !userCtx) return [];
    return allowedCaseStatusTargets(role, selectedCase.status, selectedCase, userCtx);
  }, [selectedCase, role, userCtx]);

  useEffect(() => {
    if (!selectedCase || !role || !userCtx) {
      setWorkflowStatusDraft(null);
      return;
    }
    const allowed = allowedStatusTargets;
    if (allowed.length === 0) {
      setWorkflowStatusDraft(null);
      return;
    }
    setWorkflowStatusDraft(allowed.includes(selectedCase.status) ? selectedCase.status : allowed[0]!);
  }, [selectedCase, role, userCtx, allowedStatusTargets]);

  useEffect(() => {
    if (!caseDataEnabled) {
      setError(null);
      setCases([]);
      setCaseQueueRows([]);
      return;
    }

    const unsubscribe = onSnapshot(
      collection(db, "submissions"),
      (snap) => {
        setError(null);
        if (snap.size === 0) {
          setCases([]);
          setCaseQueueRows([]);
          return;
        }
        const next = snap.docs.map((d) => normalizeSubmissionToCase(d.id, d.data()));
        setCases(next);
        if (role && userCtx) {
          const visible = filterCasesVisibleToRole(role, next, userCtx);
          setCaseQueueRows(visible.map(toCaseQueueSnapshot));
        } else {
          setCaseQueueRows([]);
        }

        // Trigger OneDrive upload for newly created submissions (→ incoming folder).
        // pushSubmissionToOneDrive is a no-op if the submission already has an
        // onedriveItemId, so this is safe to call on initial snapshot load as well.
        if (role === "owner" || role === "admin") {
          for (const change of snap.docChanges()) {
            if (change.type === "added") {
              void fetchWithAuth("/api/admin/onedrive/push-submission", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ submissionId: change.doc.id, force: false }),
              }).catch(() => {
                // Fire-and-forget — never block UI or surface errors for background sync
              });
            }
          }
        }
      },
      (err) => {
        setError(err.message || ui.errGeneric);
        setCases([]);
        setCaseQueueRows([]);
      },
    );

    return () => {
      unsubscribe();
      setCaseQueueRows([]);
    };
  }, [caseDataEnabled, setCaseQueueRows, role, userCtx, fetchWithAuth, ui.errGeneric]);

  // Reset per-case UI state when the open case changes.
  useEffect(() => {
    if (selectedId === prevSelectedId.current) return;
    prevSelectedId.current = selectedId;
    setNoteError(null);
    setNoteSavedTick(0);
    setDecryptError(null);
    setWorkflowError(null);
    setExportDocxError(null);
    setExportOneDriveError(null);
    setExportOneDriveDone(false);
    setRefreshOneDriveError(null);
    setRefreshOneDriveDone(false);
    setAssignError(null);
    setAssignPanelOpen(false);
    noteSeededFor.current = null;
    setNoteDraft("");
  }, [selectedId]);

  // Seed the note draft from the saved note once the open case is available. Without this, a
  // direct ?case= link opened before the snapshot arrives would leave an empty draft that looks
  // like an edit — and saving it would overwrite the existing note.
  useEffect(() => {
    if (!selectedCase || noteSeededFor.current === selectedCase.id) return;
    noteSeededFor.current = selectedCase.id;
    setNoteDraft(selectedCase.internalNote ?? "");
  }, [selectedCase]);

  // "+ Assign lead" on a board card links here with ?assign=1 — open the existing assign flow once.
  useEffect(() => {
    if (!selectedId || !assignRequested || !role || !mayAssignInUi(role)) return;
    setAssignPanelOpen(true);
  }, [selectedId, assignRequested, role]);

  useEffect(() => {
    const canAssign = role !== null && mayAssignInUi(role);
    // One owner/admin-only member list feeds the assignee picker, the case history actor
    // names and the Team page.
    const wantForCase = !!selectedId && canAssign;
    const wantForTeam = view === "team" && role !== null && mayAccessTeamInUi(role);
    if ((!wantForCase && !wantForTeam) || !sessionReady) return;
    let cancelled = false;
    async function loadMembers() {
      setMembersLoading(true);
      setMembersError(null);
      try {
        const user = getFirebaseAuth().currentUser;
        if (!user) {
          setMembersError(ui.errSignInAgain);
          return;
        }
        const token = await user.getIdToken(true);
        const res = await fetch("/api/workspace/users", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const text = await res.text();
        let body: unknown;
        try {
          body = text.length > 0 ? JSON.parse(text) : null;
        } catch {
          setMembersError(ui.errUnreadable);
          return;
        }
        if (!res.ok) {
          setMembersError(errorFromBody(body) ?? ui.errMembers);
          return;
        }
        if (cancelled) return;
        const raw = (body as { members?: unknown }).members;
        const list = Array.isArray(raw) ? (raw as WorkspaceMemberRow[]) : [];
        setWorkspaceMembers(list);
      } catch {
        if (!cancelled) setMembersError(ui.errNetwork);
      } finally {
        if (!cancelled) setMembersLoading(false);
      }
    }
    void loadMembers();
    return () => {
      cancelled = true;
    };
  }, [role, sessionReady, view, selectedId, ui.errSignInAgain, ui.errUnreadable, ui.errMembers, ui.errNetwork]);

  useEffect(() => {
    if (!assignPanelOpen || !selectedId) return;
    const c = cases.find((x) => x.id === selectedId);
    setAssigneeUidDraft(c?.assignedOwnerId?.trim() ?? "");
  }, [assignPanelOpen, selectedId, cases]);

  useEffect(() => {
    const ids = new Set(cases.map((c) => c.id));
    setFilingByCaseId((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const k of Object.keys(next)) {
        if (!ids.has(k)) {
          delete next[k];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [cases]);

  useEffect(() => {
    if (role === "readonly" || role === "intake") {
      setFilingByCaseId({});
    }
  }, [role]);

  useEffect(() => {
    if (!caseDataEnabled || !role || !userCtx) return;
    if (role === "intake") return;

    let cancelled = false;

    void (async () => {
      const eligible = cases.filter(
        (c) => !!c.encryptedPayload?.trim() && mayShowDecryptUi(role, c, userCtx),
      );
      const ordered = [...eligible].sort((a, b) => {
        if (selectedId && a.id === selectedId) return -1;
        if (selectedId && b.id === selectedId) return 1;
        return 0;
      });

      for (const c of ordered) {
        if (cancelled) return;
        const payload = c.encryptedPayload!.trim();
        const fp = payloadFingerprint(payload);
        if (filingByCaseIdRef.current[c.id]?.fp === fp) continue;

        try {
          const res = await fetchWithAuth(`/api/admin/submissions/${encodeURIComponent(c.id)}/decrypt`, {
            method: "GET",
          });
          const text = await res.text();
          let body: unknown;
          try {
            body = text.length > 0 ? JSON.parse(text) : null;
          } catch {
            if (c.id === selectedId) {
              setDecryptError(ui.errUnreadable);
            }
            continue;
          }
          if (!res.ok) {
            const serverError = errorFromBody(body)?.trim() ?? null;
            const msg =
              (res.status === 503 || res.status === 400) && serverError
                ? serverError
                : res.status === 401
                  ? ui.errDecryptRejected
                  : res.status === 403
                    ? ui.errDecryptForbidden
                    : res.status === 404
                      ? ui.errDecryptGone
                      : res.status === 500
                        ? ui.errDecryptFailed
                        : ui.errGeneric;
            if (c.id === selectedId) {
              setDecryptError(msg);
            }
            continue;
          }
          if (cancelled) return;
          const readout = extractDecryptedFiling(body);
          setFilingByCaseId((prev) => ({ ...prev, [c.id]: { ...readout, fp } }));
          if (c.id === selectedId) {
            setDecryptError(null);
          }
        } catch {
          if (c.id === selectedId) {
            setDecryptError(ui.errNetwork);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [cases, caseDataEnabled, fetchWithAuth, role, userCtx, selectedId, ui]);

  /** Existing workflow-status move (same API, same server-side checks and notifications). */
  async function updateCaseWorkflowStatus(next: CaseStatus, caseId: string | null = selectedId) {
    if (!caseId || !role || !userCtx) return;
    setWorkflowBusy(true);
    setWorkflowBusyId(caseId);
    setWorkflowError(null);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) {
        setWorkflowError(ui.errSignInAgain);
        return;
      }
      const token = await user.getIdToken(true);
      const res = await fetch(
        `/api/admin/submissions/${encodeURIComponent(caseId)}/workflow-status`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ caseStatus: next }),
        },
      );
      const text = await res.text();
      let body: unknown;
      try {
        body = text.length > 0 ? JSON.parse(text) : null;
      } catch {
        setWorkflowError(ui.errUnreadable);
        return;
      }
      if (!res.ok) {
        setWorkflowError(errorFromBody(body) ?? ui.errStatus);
        return;
      }
      // Stage updated — check if OneDrive sync also succeeded.
      if (typeof body === "object" && body !== null && "onedrive" in body) {
        const od = (body as { onedrive: { synced?: boolean; error?: string } }).onedrive;
        if (!od.synced && od.error) {
          setWorkflowError(fillTemplate(ui.errOneDriveSync, { error: od.error }));
        }
      }
    } catch {
      setWorkflowError(ui.errNetwork);
    } finally {
      setWorkflowBusy(false);
      setWorkflowBusyId(null);
    }
  }

  // "Delete report" stays hidden for every role until delete also removes the case's
  // Supabase attachments, its OneDrive folder and the bell alerts that point at it.
  // The API route (DELETE /api/admin/submissions/[id]/delete) is kept, owner-only.

  async function exportSelectedDocx() {
    if (!selectedId || !selectedCase || !role || !userCtx) return;
    if (!mayExportSubmissionDocx({ role, workspaceCase: selectedCase, ctx: userCtx })) return;
    setExportDocxBusy(true);
    setExportDocxError(null);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) {
        setExportDocxError(ui.errSignInAgain);
        return;
      }
      const result = await fetchSubmissionDocxDownload({
        submissionId: selectedCase.id,
        getIdToken: (forceRefresh) => user.getIdToken(!!forceRefresh),
      });
      if (!result.ok) {
        setExportDocxError(result.error || ui.errExport);
        return;
      }
      triggerBrowserDownload(result.blob, result.filename);
    } catch {
      setExportDocxError(ui.errNetwork);
    } finally {
      setExportDocxBusy(false);
    }
  }

  async function exportSelectedToOneDrive() {
    if (!selectedId || !selectedCase || !role || !userCtx) return;
    if (!mayExportSubmissionDocx({ role, workspaceCase: selectedCase, ctx: userCtx })) return;
    setExportOneDriveBusy(true);
    setExportOneDriveError(null);
    setExportOneDriveDone(false);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) {
        setExportOneDriveError(ui.errSignInAgain);
        return;
      }
      const result = await exportSubmissionToOneDrive({
        submissionId: selectedCase.id,
        getIdToken: (forceRefresh) => user.getIdToken(!!forceRefresh),
      });
      if (!result.ok) {
        setExportOneDriveError(result.error || ui.errOneDrive);
        return;
      }
      setExportOneDriveDone(true);
    } catch {
      setExportOneDriveError(ui.errNetwork);
    } finally {
      setExportOneDriveBusy(false);
    }
  }

  async function refreshSelectedOneDriveDocx() {
    if (!selectedId || !selectedCase || !role || !userCtx) return;
    if (!mayExportSubmissionDocx({ role, workspaceCase: selectedCase, ctx: userCtx })) return;
    setRefreshOneDriveBusy(true);
    setRefreshOneDriveError(null);
    setRefreshOneDriveDone(false);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) {
        setRefreshOneDriveError(ui.errSignInAgain);
        return;
      }
      const token = await user.getIdToken(true);
      const res = await fetch(
        `/api/admin/submissions/${encodeURIComponent(selectedCase.id)}/refresh-onedrive-docx`,
        { method: "POST", headers: { Authorization: `Bearer ${token}` } },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setRefreshOneDriveError(errorFromBody(data) ?? ui.errRefresh);
        return;
      }
      setRefreshOneDriveDone(true);
    } catch {
      setRefreshOneDriveError(ui.errNetwork);
    } finally {
      setRefreshOneDriveBusy(false);
    }
  }

  async function confirmAssignOwner() {
    if (!selectedCase || !assigneeUidDraft.trim() || !role || !mayAssignInUi(role)) return;
    setAssignBusy(true);
    setAssignError(null);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) {
        setAssignError(ui.errSignInAgain);
        return;
      }
      const token = await user.getIdToken(true);
      const res = await fetch(
        `/api/admin/submissions/${encodeURIComponent(selectedCase.id)}/assign-owner`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ assigneeUid: assigneeUidDraft.trim() }),
        },
      );
      const text = await res.text();
      let body: unknown;
      try {
        body = text.length > 0 ? JSON.parse(text) : null;
      } catch {
        setAssignError(ui.errUnreadable);
        return;
      }
      if (!res.ok) {
        setAssignError(errorFromBody(body) ?? ui.errAssign);
        return;
      }
      setAssignPanelOpen(false);
      if (assignRequested) {
        router.replace(`${basePath}?case=${encodeURIComponent(selectedCase.id)}`);
      }
    } catch {
      setAssignError(ui.errNetwork);
    } finally {
      setAssignBusy(false);
    }
  }

  /** Existing reviewerNote write (reviewer-action API, action "save_reviewer_note"). */
  async function saveReviewerNote() {
    if (!caseDataEnabled || authState.status !== "signedInWorkspace" || !role || !userCtx) return;
    if (!selectedId) return;
    const sel = cases.find((x) => x.id === selectedId);
    if (!sel) return;
    if (role === "reviewer" && !isCaseAssignedToWorkspaceUser(sel, userCtx)) {
      return;
    }
    setNoteError(null);
    setNotePending(true);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) {
        setNoteError(ui.errSignInAgain);
        return;
      }
      const token = await user.getIdToken(true);
      const res = await fetch(`/api/admin/submissions/${encodeURIComponent(selectedId)}/reviewer-action`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_reviewer_note", reviewerNote: noteDraft }),
      });
      if (!res.ok) {
        const data: unknown = await res.json().catch(() => null);
        setNoteError(errorFromBody(data) ?? ui.errNote);
        return;
      }
      setNoteSavedTick((n) => n + 1);
    } catch {
      setNoteError(ui.errNetwork);
    } finally {
      setNotePending(false);
    }
  }

  if (!sessionReady) {
    return (
      <div className="desk-container desk-container--page">
        <p className="desk-muted" role="status">{labels.loadingSession}</p>
      </div>
    );
  }

  if (!role) {
    return (
      <div className="desk-container desk-container--page">
        <p className="desk-muted">{labels.loadingRole}</p>
      </div>
    );
  }

  if (role === "readonly" && view !== "analytics") {
    return (
      <div className="desk-container desk-container--page">
        <p className="desk-muted" role="status">{labels.openingAnalytics}</p>
      </div>
    );
  }

  if (view === "analytics" && role !== "readonly") {
    return (
      <div className="desk-container desk-container--page">
        <p className="desk-muted" role="status">{labels.redirectingAnalytics}</p>
      </div>
    );
  }

  if (role === "readonly" && view === "analytics") {
    const tiles = [
      { label: ui.analyticsReports30d, hint: ui.analyticsReports30dHint },
      { label: ui.analyticsMedianTriage, hint: ui.analyticsMedianTriageHint },
      { label: ui.analyticsResolved, hint: ui.analyticsResolvedHint },
      { label: ui.analyticsActiveReviewers, hint: ui.analyticsActiveReviewersHint },
    ];
    return (
      <div className="desk-container desk-container--page">
        <div className="desk-card">
          <h1 className="page-title">{labels.analyticsTitle}</h1>
          <p className="desk-muted">{labels.analyticsDesc}</p>
          <div className="analytics-grid">
            {tiles.map((m) => (
              <div key={m.label} className="analytics-tile">
                <div className="desk-muted">{m.label}</div>
                <div className="analytics-value">—</div>
                <p className="desk-muted desk-muted--small">{m.hint}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="desk-container desk-container--page">
        <div className="desk-card">
          <h1 className="page-title">{labels.errorSomethingWentWrong}</h1>
          <p className="desk-muted">{error}</p>
        </div>
      </div>
    );
  }

  if (view === "team") {
    if (!mayAccessTeamInUi(role)) {
      return (
        <div className="desk-container desk-container--page">
          <div className="desk-card">
            <h1 className="page-title">{labels.teamPageTitle}</h1>
            <p className="desk-muted">{labels.teamRosterLimitedBody}</p>
          </div>
        </div>
      );
    }
    const signedIn = authState.status === "signedInWorkspace";
    const selfUid = signedIn ? authState.user.uid : null;
    const selfName = signedIn
      ? authState.user.displayName?.trim() || nameFromEmail(authState.user.email) || ui.teamMemberFallback
      : ui.teamMemberFallback;
    const selfEmail = signedIn ? authState.user.email : null;
    const selfRole = signedIn ? labels.roleLabels[authState.role] : ui.teamSignedOut;
    // Real workspace members only (from /api/workspace/users); the signed-in user is shown above.
    const teamColleagues = workspaceMembers.filter((m) => m.uid !== selfUid);

    return (
      <div className="desk-container desk-container--page">
        <div className="desk-card team-card">
          <h1 className="page-title">{labels.teamPageTitle}</h1>
          <p className="desk-muted">{labels.teamPageIntro}</p>

          <h2 className="desk-card-title">{labels.teamYouLabel}</h2>
          <div className="team-you">
            <span className="desk-avatar" aria-hidden="true">{nameInitial(selfName)}</span>
            <div>
              <div className="team-name" dir="auto">{selfName}</div>
              {selfEmail ? <div className="desk-muted" dir="ltr">{selfEmail}</div> : null}
              <div className="desk-muted">{selfRole}</div>
            </div>
          </div>

          <h2 className="desk-card-title">{labels.teamColleaguesLabel}</h2>
          {membersLoading ? (
            <p className="desk-muted" role="status">{labels.teamMembersLoading}</p>
          ) : membersError ? (
            <div className="desk-alert desk-alert--danger" role="alert">
              {membersError}
            </div>
          ) : teamColleagues.length === 0 ? (
            <p className="desk-muted">{labels.teamEmptyState}</p>
          ) : (
            <ul className="team-list">
              {teamColleagues.map((m) => {
                const memberName = m.displayName?.trim() || nameFromEmail(m.email) || "—";
                const memberRole =
                  (labels.roleLabels as Record<string, string | undefined>)[m.role] ?? m.role;
                return (
                  <li key={m.uid} className="team-row">
                    <span className="desk-avatar desk-avatar--sm" aria-hidden="true">{nameInitial(memberName)}</span>
                    <span className="team-name" dir="auto">{memberName}</span>
                    <span className="desk-muted">{memberRole}</span>
                    {m.email ? <span className="desk-muted team-email" dir="ltr">{m.email}</span> : null}
                  </li>
                );
              })}
            </ul>
          )}

          <p className="desk-muted desk-muted--small">{labels.teamColleaguesCountNote}</p>
        </div>
      </div>
    );
  }

  // ── Case page ────────────────────────────────────────────────────────────────
  if (selectedId) {
    if (!selectedCase) {
      return (
        <div className="desk-container desk-container--page">
          <div className="desk-card">
            {cases.length === 0 ? (
              <p className="desk-muted" role="status">{ui.loadingDesk}</p>
            ) : (
              <>
                <h1 className="page-title">{ui.caseNotFoundTitle}</h1>
                <p className="desk-muted">{ui.caseNotFoundBody}</p>
                <Link href={basePath} className="desk-link">
                  {ui.backToPipeline}
                </Link>
              </>
            )}
          </div>
        </div>
      );
    }
    const c = selectedCase;
    const filing = filingByCaseId[c.id];
    const showDecrypt = userCtx ? mayShowDecryptUi(role, c, userCtx) : false;
    const decryptLoading = showDecrypt && !!c.encryptedPayload?.trim() && !filing && !decryptError;
    const showExports = !!userCtx && mayExportSubmissionDocx({ role, workspaceCase: c, ctx: userCtx });
    const showStatusPicker = userCtx ? mayChangeCaseStatusInUi(role, c, userCtx) : false;
    const canAccept = showStatusPicker && c.status === "incoming" && allowedStatusTargets.includes("raw");

    return (
      <CasePage
        key={c.id}
        item={c}
        filing={filing}
        role={role}
        basePath={basePath}
        fetchWithAuth={fetchWithAuth}
        workspaceMembers={workspaceMembers}
        showDecrypt={showDecrypt}
        decryptError={decryptError}
        decryptLoading={decryptLoading}
        canAccept={canAccept}
        showStatusPicker={showStatusPicker}
        allowedStatusTargets={allowedStatusTargets}
        workflowStatusDraft={workflowStatusDraft}
        setWorkflowStatusDraft={setWorkflowStatusDraft}
        workflowBusy={workflowBusy}
        workflowError={workflowError}
        onMove={(to) => void updateCaseWorkflowStatus(to, c.id)}
        notesEnabled={mayEditInternalNotesInUi(role)}
        noteDraft={noteDraft}
        setNoteDraft={setNoteDraft}
        notePending={notePending}
        noteError={noteError}
        noteSavedTick={noteSavedTick}
        onSaveNote={() => void saveReviewerNote()}
        showAssign={canAssignItem(role)}
        assignPanelOpen={assignPanelOpen}
        setAssignPanelOpen={setAssignPanelOpen}
        membersLoading={membersLoading}
        membersError={membersError}
        assigneeUidDraft={assigneeUidDraft}
        setAssigneeUidDraft={setAssigneeUidDraft}
        assignBusy={assignBusy}
        assignError={assignError}
        onConfirmAssign={() => void confirmAssignOwner()}
        showPriorityDue={userCtx ? mayChangePriorityScaffoldInUi(role, c, userCtx) : false}
        showExports={showExports}
        exportDocxBusy={exportDocxBusy}
        exportDocxError={exportDocxError}
        onExportDocx={() => void exportSelectedDocx()}
        exportOneDriveBusy={exportOneDriveBusy}
        exportOneDriveError={exportOneDriveError}
        exportOneDriveDone={exportOneDriveDone}
        onExportOneDrive={() => void exportSelectedToOneDrive()}
        refreshOneDriveBusy={refreshOneDriveBusy}
        refreshOneDriveError={refreshOneDriveError}
        refreshOneDriveDone={refreshOneDriveDone}
        onRefreshOneDrive={() => void refreshSelectedOneDriveDocx()}
      />
    );
  }

  // ── Pipeline board ───────────────────────────────────────────────────────────
  const canMoveOnBoard = (c: WorkspaceCase) =>
    !!userCtx &&
    c.status === "incoming" &&
    mayChangeCaseStatusInUi(role, c, userCtx) &&
    allowedCaseStatusTargets(role, c.status, c, userCtx).includes("raw");

  return (
    <>
      <BoardHero openCount={openCount} incomingCount={incomingCount} />
      {cases.length === 0 ? (
        <div className="desk-container board-wrap">
          <div className="desk-card board-empty">
            <h2 className="desk-card-title">{ui.boardEmptyTitle}</h2>
            <p className="desk-muted">{ui.boardEmptyBody}</p>
          </div>
        </div>
      ) : (
        <PipelineBoard
          cases={boardCases}
          filingByCaseId={filingByCaseId}
          filter={boardFilter}
          basePath={basePath}
          canAccept={canMoveOnBoard}
          canAssign={canAssignItem(role)}
          acceptingId={workflowBusyId}
          busy={workflowBusy}
          error={workflowError}
          onAccept={(id) => void updateCaseWorkflowStatus("raw", id)}
        />
      )}
    </>
  );
}
