"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CaseStatus, PriorityLevel, WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
import { PRIORITY_KEYS } from "@/app/_lib/caseWorkspaceModel";
import type { CachedCaseFiling } from "@/app/_lib/decryptedSubmissionReadout";
import type { WorkspaceRole } from "@/app/_lib/rbac";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
import { getFirebaseAuth } from "@/app/_lib/firebase/auth";
import { fetchSubmissionAttachmentSignedUrl, openSignedUrlInNewTab } from "@/app/_lib/downloadSubmissionAttachment";
import {
  daysSince,
  fileBadge,
  fileKind,
  fileKindLabel,
  fillTemplate,
  formatAge,
  formatDateTime,
  formatDdMmYyyy,
  formatFileSize,
  formatNumber,
  isoToDdMmYyyy,
  nameFromEmail,
  nameInitial,
  parseDdMmYyyy,
} from "@/app/_lib/i18n/format";
import { ItemAssignmentPanel } from "@/components/items/ItemAssignmentPanel";
import { caseText, leadName } from "@/components/items/caseText";
import { ChevronIcon, ClockIcon, DownloadIcon, LockIcon } from "@/components/items/DeskIcons";

export type WorkspaceMemberRow = {
  uid: string;
  email: string | null;
  displayName: string | null;
  role: string;
};

type AuditEvent = {
  id: string;
  action: string;
  adminUid: string | null;
  adminEmail: string | null;
  createdAt: string | null;
  details: Record<string, unknown> | null;
};

/** Access events (opening the filing, downloading files, deletion) are not shown as case history. */
const HIDDEN_HISTORY_ACTIONS = new Set(["decrypt", "download_attachment", "delete"]);

const PRIORITY_AUTOSAVE_MS = 400;
const DUE_AUTOSAVE_MS = 900;

type SaveState = "idle" | "saving" | "saved" | "error";

function apiErrorMessage(body: unknown): string | null {
  if (!body || typeof body !== "object" || !("error" in body)) return null;
  const err = (body as { error?: unknown }).error;
  return typeof err === "string" && err.trim() ? err : null;
}

function isOverdue(c: WorkspaceCase): boolean {
  if (!c.dueDate || c.status === "reviewed" || c.status === "designed") return false;
  const t = new Date(c.dueDate).getTime();
  return !Number.isNaN(t) && t < Date.now();
}

/** `YYYY-MM-DD` of a stored due date (UTC parts), or "" — the shape the due-date API accepts. */
function ymdFromIso(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

export function CasePage(props: {
  item: WorkspaceCase;
  filing: CachedCaseFiling | undefined;
  role: WorkspaceRole;
  basePath: string;
  fetchWithAuth: (url: string, init?: RequestInit) => Promise<Response>;
  /** Members for actor names + the assign picker (owner/admin only; empty otherwise). */
  workspaceMembers: WorkspaceMemberRow[];
  // Filing
  showDecrypt: boolean;
  decryptError: string | null;
  decryptLoading: boolean;
  // Stage
  canAccept: boolean;
  showStatusPicker: boolean;
  allowedStatusTargets: CaseStatus[];
  workflowStatusDraft: CaseStatus | null;
  setWorkflowStatusDraft: (v: CaseStatus) => void;
  workflowBusy: boolean;
  workflowError: string | null;
  onMove: (to: CaseStatus) => void;
  // Notes
  notesEnabled: boolean;
  noteDraft: string;
  setNoteDraft: (v: string) => void;
  notePending: boolean;
  noteError: string | null;
  noteSavedTick: number;
  onSaveNote: () => void;
  // Lead
  showAssign: boolean;
  assignPanelOpen: boolean;
  setAssignPanelOpen: (open: boolean) => void;
  membersLoading: boolean;
  membersError: string | null;
  assigneeUidDraft: string;
  setAssigneeUidDraft: (v: string) => void;
  assignBusy: boolean;
  assignError: string | null;
  onConfirmAssign: () => void;
  // Priority + due date
  showPriorityDue: boolean;
  // Exports
  showExports: boolean;
  exportDocxBusy: boolean;
  exportDocxError: string | null;
  onExportDocx: () => void;
  exportOneDriveBusy: boolean;
  exportOneDriveError: string | null;
  exportOneDriveDone: boolean;
  onExportOneDrive: () => void;
  refreshOneDriveBusy: boolean;
  refreshOneDriveError: string | null;
  refreshOneDriveDone: boolean;
  onRefreshOneDrive: () => void;
}) {
  const { item, filing, role, basePath, fetchWithAuth } = props;
  const { labels, locale } = useDashboardBranding();
  const ui = labels.deskUi;
  const t = caseText(item, filing, ui);
  const stageOrder = labels.workflow.stageOrder;
  const stageIndex = stageOrder.indexOf(item.status);
  const lead = leadName(item);
  const overdue = isOverdue(item);
  const anyBusy = props.workflowBusy || props.notePending || props.assignBusy;

  // ── Priority + due date: save automatically, same API calls as before ─────────
  const [priorityDraft, setPriorityDraft] = useState<PriorityLevel>(item.priority);
  const [dueDraft, setDueDraft] = useState<string>(isoToDdMmYyyy(item.dueDate));
  const [dueInvalid, setDueInvalid] = useState(false);
  const [fieldState, setFieldState] = useState<SaveState>("idle");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const priorityTimer = useRef<number | null>(null);
  const dueTimer = useRef<number | null>(null);
  const editingDue = useRef(false);
  const lastSavedDue = useRef<string>(ymdFromIso(item.dueDate));

  // Follow server values (snapshot listener) unless the user is mid-edit.
  useEffect(() => {
    if (priorityTimer.current === null) setPriorityDraft(item.priority);
  }, [item.priority]);
  useEffect(() => {
    lastSavedDue.current = ymdFromIso(item.dueDate);
    if (!editingDue.current && dueTimer.current === null) {
      setDueDraft(isoToDdMmYyyy(item.dueDate));
      setDueInvalid(false);
    }
  }, [item.dueDate]);
  useEffect(
    () => () => {
      if (priorityTimer.current !== null) window.clearTimeout(priorityTimer.current);
      if (dueTimer.current !== null) window.clearTimeout(dueTimer.current);
    },
    [],
  );

  const postField = useCallback(
    async (path: "priority" | "due-date", body: Record<string, unknown>, failMsg: string): Promise<boolean> => {
      setFieldState("saving");
      setFieldError(null);
      try {
        const res = await fetchWithAuth(`/api/admin/submissions/${encodeURIComponent(item.id)}/${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const text = await res.text();
        let parsed: unknown = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          /* ignore */
        }
        if (!res.ok) {
          setFieldState("error");
          setFieldError(apiErrorMessage(parsed) ?? failMsg);
          return false;
        }
        setFieldState("saved");
        return true;
      } catch {
        setFieldState("error");
        setFieldError(ui.errNetwork);
        return false;
      }
    },
    [fetchWithAuth, item.id, ui.errNetwork],
  );

  function onPriorityChange(next: PriorityLevel) {
    setPriorityDraft(next);
    if (priorityTimer.current !== null) window.clearTimeout(priorityTimer.current);
    priorityTimer.current = window.setTimeout(() => {
      priorityTimer.current = null;
      if (next === item.priority) return;
      void postField("priority", { priority: next }, ui.errPriority).then((ok) => {
        if (!ok) setPriorityDraft(item.priority);
      });
    }, PRIORITY_AUTOSAVE_MS);
  }

  const saveDue = useCallback(
    (raw: string) => {
      const trimmed = raw.trim();
      const ymd = trimmed ? parseDdMmYyyy(trimmed) : "";
      if (ymd === null) {
        setDueInvalid(true);
        return;
      }
      setDueInvalid(false);
      if (ymd === lastSavedDue.current) return;
      lastSavedDue.current = ymd;
      void postField("due-date", { dueDate: ymd || null }, ui.errDueDate).then((ok) => {
        if (!ok) lastSavedDue.current = ymdFromIso(item.dueDate);
      });
    },
    [item.dueDate, postField, ui.errDueDate],
  );

  function onDueChange(raw: string) {
    setDueDraft(raw);
    if (dueTimer.current !== null) window.clearTimeout(dueTimer.current);
    // Only auto-save once the entry is a complete date (or cleared); partial typing waits for blur.
    const trimmed = raw.trim();
    if (trimmed && parseDdMmYyyy(trimmed) === null) {
      dueTimer.current = null;
      return;
    }
    dueTimer.current = window.setTimeout(() => {
      dueTimer.current = null;
      saveDue(raw);
    }, DUE_AUTOSAVE_MS);
  }

  function onDueBlur() {
    editingDue.current = false;
    if (dueTimer.current !== null) {
      window.clearTimeout(dueTimer.current);
      dueTimer.current = null;
    }
    saveDue(dueDraft);
  }

  function onDueClear() {
    if (dueTimer.current !== null) {
      window.clearTimeout(dueTimer.current);
      dueTimer.current = null;
    }
    setDueDraft("");
    saveDue("");
  }

  // ── Case history (existing submissionAudit read route) ─────────────────────────
  const [history, setHistory] = useState<AuditEvent[] | null>(null);
  const [historyHidden, setHistoryHidden] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchWithAuth(`/api/admin/submissions/${encodeURIComponent(item.id)}/audit`, {
          method: "GET",
        });
        const body = (await res.json().catch(() => null)) as { events?: unknown; warning?: unknown } | null;
        if (cancelled) return;
        // The route logs query failures (e.g. a missing index) server-side and returns a warning;
        // in that case the section is hidden instead of showing a broken or partial history.
        if (!res.ok || !body || !Array.isArray(body.events) || typeof body.warning === "string") {
          setHistoryHidden(true);
          return;
        }
        setHistoryHidden(false);
        setHistory(body.events as AuditEvent[]);
      } catch {
        if (!cancelled) setHistoryHidden(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchWithAuth, item.id, item.updatedAt, props.noteSavedTick]);

  const memberNameByUid = useMemo(() => {
    const m = new Map<string, string>();
    for (const mem of props.workspaceMembers) {
      const n = mem.displayName?.trim() || nameFromEmail(mem.email);
      if (n) m.set(mem.uid, n);
    }
    return m;
  }, [props.workspaceMembers]);

  const historyRows = useMemo(() => {
    if (!history) return [];
    const stageName = (v: unknown) => {
      const s = str(v);
      return s && s in labels.caseStatusLabels ? labels.caseStatusLabels[s as CaseStatus] : null;
    };
    const priorityName = (v: unknown) => {
      const s = str(v);
      return s && (PRIORITY_KEYS as readonly string[]).includes(s)
        ? labels.priorityLabels[s as PriorityLevel]
        : null;
    };
    return history
      .filter((e) => !HIDDEN_HISTORY_ACTIONS.has(e.action))
      .slice()
      .sort((a, b) => (b.createdAt ? Date.parse(b.createdAt) : 0) - (a.createdAt ? Date.parse(a.createdAt) : 0))
      .map((e) => {
        const d = e.details ?? {};
        let text = ui.historyOther;
        switch (e.action) {
          case "update_case_status": {
            const from = stageName(d.from);
            const to = stageName(d.to);
            text = to ? (from ? fillTemplate(ui.historyMoved, { from, to }) : fillTemplate(ui.historyMovedTo, { to })) : ui.historyOther;
            break;
          }
          case "mark_in_review":
            text = fillTemplate(ui.historyMovedTo, { to: labels.caseStatusLabels.in_review });
            break;
          case "mark_verified":
            text = fillTemplate(ui.historyMovedTo, { to: labels.caseStatusLabels.reviewed });
            break;
          case "update_priority": {
            const from = priorityName(d.from);
            const to = priorityName(d.to);
            text = to ? (from ? fillTemplate(ui.historyPriority, { from, to }) : fillTemplate(ui.historyPriorityTo, { to })) : ui.historyOther;
            break;
          }
          case "update_due_date": {
            const to = str(d.to);
            text = to ? fillTemplate(ui.historyDueSet, { to: formatDdMmYyyy(to, locale) }) : ui.historyDueCleared;
            break;
          }
          case "assign_owner": {
            const raw = str(d.assignedOwnerName);
            const name =
              (str(d.assigneeUid) && memberNameByUid.get(str(d.assigneeUid)!)) ||
              (raw && raw.includes("@") ? nameFromEmail(raw) : raw) ||
              ui.teamMemberFallback;
            text = fillTemplate(ui.historyAssigned, { name });
            break;
          }
          case "save_reviewer_note":
            text = ui.historyNote;
            break;
          case "export_docx":
            text =
              d.destination === "oneDrive"
                ? d.action === "refresh"
                  ? ui.historyRefreshOneDrive
                  : ui.historyExportOneDrive
                : ui.historyExportWord;
            break;
        }
        const actor =
          (e.adminUid && memberNameByUid.get(e.adminUid)) || nameFromEmail(e.adminEmail) || ui.teamMemberFallback;
        return { id: e.id, text, actor, when: formatDateTime(e.createdAt, locale) };
      });
  }, [history, labels.caseStatusLabels, labels.priorityLabels, locale, memberNameByUid, ui]);

  // ── Attachments (existing signed-URL download) ─────────────────────────────────
  const attachments = (item.attachments ?? []).length > 0 ? item.attachments ?? [] : filing?.attachments ?? [];
  const [busyAttachment, setBusyAttachment] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState<Record<string, string>>({});

  async function downloadAttachment(attachmentId: string) {
    if (busyAttachment) return;
    setBusyAttachment(attachmentId);
    setAttachmentError((p) => {
      const n = { ...p };
      delete n[attachmentId];
      return n;
    });
    try {
      const result = await fetchSubmissionAttachmentSignedUrl({
        submissionId: item.id,
        attachmentId,
        getIdToken: async (forceRefresh) => {
          const user = getFirebaseAuth().currentUser;
          if (!user) throw new Error(ui.errSignInAgain);
          return user.getIdToken(!!forceRefresh);
        },
      });
      if (!result.ok) {
        setAttachmentError((p) => ({ ...p, [attachmentId]: result.error || ui.errAttachment }));
        return;
      }
      openSignedUrlInNewTab(result.signedUrl);
    } catch {
      setAttachmentError((p) => ({ ...p, [attachmentId]: ui.errAttachment }));
    } finally {
      setBusyAttachment(null);
    }
  }

  // ── Header pieces ──────────────────────────────────────────────────────────────
  const updatedDays = daysSince(item.updatedAt ?? item.createdAt);
  const updatedAge = updatedDays === null ? null : formatAge(updatedDays, ui, locale);
  const sortedTargets = props.allowedStatusTargets
    .slice()
    .sort((a, b) => stageOrder.indexOf(a) - stageOrder.indexOf(b));
  const showAccept = item.status === "incoming" && props.canAccept;
  const showMove = !showAccept && props.showStatusPicker && sortedTargets.length > 0 && !!props.workflowStatusDraft;
  const noteDirty = props.noteDraft !== (item.internalNote ?? "");

  return (
    <>
      <section className="masthead-hero masthead-hero--case" aria-labelledby="case-title">
        <div className="desk-container">
          <nav className="crumbs" aria-label={ui.breadcrumbAria}>
            <ol>
              <li>
                <Link href={basePath}>{ui.tabPipeline}</Link>
                <ChevronIcon />
              </li>
              <li>
                <span>{labels.caseStatusLabels[item.status]}</span>
                <ChevronIcon />
              </li>
              <li aria-current="page">
                <span dir="ltr" lang="en">
                  {t.ref}
                </span>
              </li>
            </ol>
          </nav>

          <div className="case-hero-row">
            <div className="case-hero-main">
              <h1 id="case-title" className="case-title" dir="auto">
                {t.title}
              </h1>
              <p className="case-meta">
                <span dir="auto">{t.reporter}</span>
                {updatedAge ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {ui.lastUpdated} {updatedAge}
                    </span>
                  </>
                ) : null}
                <span className="enc-chip enc-chip--inline">
                  <LockIcon />
                  {ui.encryptedChip}
                </span>
              </p>
            </div>

            <div className="case-hero-action">
              {showAccept ? (
                <button
                  type="button"
                  className="desk-btn desk-btn--signal"
                  disabled={anyBusy}
                  onClick={() => props.onMove("raw")}
                >
                  {props.workflowBusy ? ui.accepting : ui.acceptToRaw}
                </button>
              ) : showMove ? (
                <div className="move-control">
                  <label htmlFor="move-stage" className="move-label">
                    {ui.moveTo}
                  </label>
                  <div className="move-row">
                    <select
                      id="move-stage"
                      className="desk-select desk-select--mast"
                      value={props.workflowStatusDraft ?? item.status}
                      onChange={(e) => props.setWorkflowStatusDraft(e.target.value as CaseStatus)}
                      disabled={props.workflowBusy}
                    >
                      {sortedTargets.map((s) => (
                        <option key={s} value={s}>
                          {labels.caseStatusLabels[s]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="desk-btn desk-btn--signal"
                      disabled={anyBusy || props.workflowStatusDraft === item.status || !props.workflowStatusDraft}
                      onClick={() => props.workflowStatusDraft && props.onMove(props.workflowStatusDraft)}
                    >
                      {props.workflowBusy ? ui.moving : ui.moveButton}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {props.workflowError ? (
            <div className="desk-alert desk-alert--on-ink" role="alert">
              {props.workflowError}
            </div>
          ) : null}

          <ol className="step-tracker" aria-label={ui.stepTrackerAria}>
            {stageOrder.map((s, i) => {
              const state = i < stageIndex ? "done" : i === stageIndex ? "current" : "todo";
              return (
                <li key={s} className={`step step--${state}`} aria-current={state === "current" ? "step" : undefined}>
                  <span className="step-num" aria-hidden="true">
                    {formatNumber(i + 1, locale)}
                  </span>
                  <span className="step-name">{labels.caseStatusLabels[s]}</span>
                  {state === "current" ? <span className="sr-only"> ({ui.stepCurrent})</span> : null}
                </li>
              );
            })}
          </ol>
        </div>
      </section>

      <div className="desk-container case-layout">
        <div className="case-main">
          <section className="desk-card" aria-labelledby="sec-filing">
            <h2 id="sec-filing" className="desk-card-title">
              {ui.fromReporter}
            </h2>
            {!props.showDecrypt ? (
              <p className="desk-muted">{ui.filingHiddenForRole}</p>
            ) : !item.encryptedPayload?.trim() ? (
              <p className="desk-muted">{labels.detailSectionLabels.noReporterLetter}</p>
            ) : props.decryptError ? (
              <div className="desk-alert desk-alert--danger" role="alert">
                {props.decryptError}
              </div>
            ) : props.decryptLoading || !filing ? (
              <p className="desk-muted" role="status">
                {labels.detailSectionLabels.decryptLoading}
              </p>
            ) : (
              <div className="filing">
                <div>
                  <h3 className="desk-kicker">{ui.titleAsFiled}</h3>
                  <p className="filing-title" dir="auto">
                    {filing.title?.trim() || t.title}
                  </p>
                </div>
                <div>
                  <h3 className="desk-kicker">{ui.reporterText}</h3>
                  <div className="filing-body" dir="auto">
                    {t.body?.trim() ? t.body : labels.detailSectionLabels.noBodyText}
                  </div>
                </div>
              </div>
            )}
          </section>

          <section className="desk-card" aria-labelledby="sec-attachments">
            <h2 id="sec-attachments" className="desk-card-title">
              {ui.attachmentsTitle}
            </h2>
            {attachments.length === 0 ? (
              <p className="desk-muted">{ui.attachmentsEmpty}</p>
            ) : (
              <ul className="attach-list">
                {attachments.map((a) => {
                  const kind = fileKind(a.name, a.mimeType);
                  const size = formatFileSize(a.size, ui, locale);
                  return (
                    <li key={a.id} className="attach-row">
                      <span className={`file-badge file-badge--${kind}`} aria-hidden="true" dir="ltr">
                        {fileBadge(a.name, kind)}
                      </span>
                      <span className="attach-text">
                        <span className="attach-name" dir="auto">
                          {a.name}
                        </span>
                        <span className="attach-meta">
                          {fileKindLabel(kind, ui)}
                          {size ? ` · ${size}` : ""}
                        </span>
                        {attachmentError[a.id] ? (
                          <span className="attach-error" role="alert">
                            {attachmentError[a.id]}
                          </span>
                        ) : null}
                      </span>
                      {props.showDecrypt ? (
                        <button
                          type="button"
                          className="desk-btn desk-btn--quiet"
                          disabled={busyAttachment !== null}
                          onClick={() => void downloadAttachment(a.id)}
                          aria-label={`${ui.download}: ${a.name}`}
                        >
                          <DownloadIcon />
                          <span aria-hidden="true">{busyAttachment === a.id ? ui.opening : ui.download}</span>
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="desk-card" aria-labelledby="sec-notes">
            <h2 id="sec-notes" className="desk-card-title">
              {ui.notesTitle}
            </h2>
            <p className="desk-muted desk-muted--tight">{ui.notesHint}</p>
            <div className="note-current">
              <h3 className="desk-kicker">{ui.notesCurrent}</h3>
              {item.internalNote?.trim() ? (
                <p className="note-text" dir="auto">
                  {item.internalNote}
                </p>
              ) : (
                <p className="desk-muted">{ui.notesEmpty}</p>
              )}
            </div>
            <label htmlFor="note-draft" className="sr-only">
              {ui.notesTitle}
            </label>
            <textarea
              id="note-draft"
              className="desk-textarea"
              rows={4}
              dir="auto"
              value={props.noteDraft}
              placeholder={ui.notesPlaceholder}
              onChange={(e) => props.setNoteDraft(e.target.value)}
              disabled={!props.notesEnabled || props.notePending}
            />
            <div className="note-actions">
              <button
                type="button"
                className="desk-btn desk-btn--ink"
                disabled={!props.notesEnabled || props.notePending || !noteDirty}
                onClick={props.onSaveNote}
              >
                {props.notePending ? ui.notesSaving : ui.notesSave}
              </button>
              <span className="note-status" role="status">
                {noteDirty ? ui.notesUnsaved : props.noteSavedTick > 0 ? ui.notesSaved : ""}
              </span>
            </div>
            {props.noteError ? (
              <div className="desk-alert desk-alert--danger" role="alert">
                {props.noteError}
              </div>
            ) : null}
          </section>

          {historyHidden ? null : (
            <section className="desk-card" aria-labelledby="sec-history">
              <h2 id="sec-history" className="desk-card-title">
                {ui.historyTitle}
              </h2>
              {history === null ? (
                <p className="desk-muted" role="status">
                  {ui.historyLoading}
                </p>
              ) : historyRows.length === 0 ? (
                <p className="desk-muted">{ui.historyEmpty}</p>
              ) : (
                <ol className="history-list">
                  {historyRows.map((h) => (
                    <li key={h.id} className="history-row">
                      <span className="history-dot" aria-hidden="true" />
                      <span className="history-text">
                        <span className="history-what">{h.text}</span>
                        <span className="history-meta">
                          <span dir="auto">{fillTemplate(ui.historyBy, { name: h.actor })}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{h.when}</span>
                        </span>
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}
        </div>

        <aside className="case-side">
          <section className="desk-card" aria-label={ui.sideCardAria}>
            <div className="side-field">
              <h2 className="side-label">{ui.leadLabel}</h2>
              <div className="side-lead">
                <span className={`desk-avatar${lead ? " desk-avatar--lead" : " desk-avatar--empty"}`} aria-hidden="true">
                  {lead ? nameInitial(lead) : "+"}
                </span>
                <span className="side-lead-name" dir="auto">
                  {lead ?? ui.unassigned}
                </span>
                {props.showAssign ? (
                  <button
                    type="button"
                    className="desk-btn desk-btn--quiet desk-btn--small"
                    aria-expanded={props.assignPanelOpen}
                    onClick={() => props.setAssignPanelOpen(!props.assignPanelOpen)}
                    disabled={props.assignBusy}
                  >
                    {props.assignPanelOpen
                      ? labels.actionLabels.cancel
                      : lead
                        ? ui.changeLead
                        : ui.assignLeadShort}
                  </button>
                ) : null}
              </div>
              {props.assignPanelOpen && props.showAssign ? (
                <ItemAssignmentPanel
                  open
                  managingEditorDesk={role === "owner" || role === "admin"}
                  role={role}
                  membersLoading={props.membersLoading}
                  membersError={props.membersError}
                  workspaceMembers={props.workspaceMembers}
                  assigneeUidDraft={props.assigneeUidDraft}
                  assignBusy={props.assignBusy}
                  assignError={props.assignError}
                  onChangeAssigneeUid={props.setAssigneeUidDraft}
                  onConfirm={props.onConfirmAssign}
                  onCancel={() => props.setAssignPanelOpen(false)}
                />
              ) : null}
            </div>

            <div className="side-field">
              {props.showPriorityDue ? (
                <label htmlFor="priority-select" className="side-label">
                  {ui.priorityLabel}
                </label>
              ) : (
                <span className="side-label">{ui.priorityLabel}</span>
              )}
              {props.showPriorityDue ? (
                <select
                  id="priority-select"
                  className="desk-select"
                  value={priorityDraft}
                  onChange={(e) => onPriorityChange(e.target.value as PriorityLevel)}
                >
                  {PRIORITY_KEYS.map((p) => (
                    <option key={p} value={p}>
                      {labels.priorityLabels[p]}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="side-value">
                  {labels.priorityLabels[item.priority]}
                </p>
              )}
            </div>

            <div className="side-field">
              {props.showPriorityDue ? (
                <label htmlFor="due-input" className="side-label">
                  {ui.dueLabel}
                  {overdue ? <span className="due-flag">{ui.overdue}</span> : null}
                </label>
              ) : (
                <span className="side-label">
                  {ui.dueLabel}
                  {overdue ? <span className="due-flag">{ui.overdue}</span> : null}
                </span>
              )}
              {props.showPriorityDue ? (
                <>
                  <div className="due-row">
                    <input
                      id="due-input"
                      className={`desk-input${dueInvalid ? " is-invalid" : ""}`}
                      type="text"
                      inputMode="numeric"
                      dir="ltr"
                      autoComplete="off"
                      placeholder={ui.duePlaceholder}
                      value={dueDraft}
                      aria-invalid={dueInvalid}
                      aria-describedby={dueInvalid ? "due-hint" : undefined}
                      onFocus={() => {
                        editingDue.current = true;
                      }}
                      onChange={(e) => onDueChange(e.target.value)}
                      onBlur={onDueBlur}
                    />
                    {dueDraft ? (
                      <button
                        type="button"
                        className="desk-icon-btn"
                        aria-label={ui.dueClear}
                        title={ui.dueClear}
                        onClick={onDueClear}
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    ) : null}
                  </div>
                  {dueInvalid ? (
                    <p id="due-hint" className="field-hint field-hint--error">
                      {ui.dueInvalid}
                    </p>
                  ) : null}
                </>
              ) : (
                <p className="side-value">
                  {item.dueDate ? formatDdMmYyyy(item.dueDate, locale) : "—"}
                </p>
              )}
            </div>

            {props.showPriorityDue ? (
              <p className="autosave-note" role="status" aria-live="polite">
                <ClockIcon size={13} />
                <span>
                  {fieldState === "saving"
                    ? ui.autosaveSaving
                    : fieldState === "saved"
                      ? ui.autosaveSaved
                      : ui.autosaveNote}
                </span>
              </p>
            ) : null}
            {fieldError ? (
              <div className="desk-alert desk-alert--danger" role="alert">
                {fieldError}
              </div>
            ) : null}
          </section>

          {props.showExports ? (
            <section className="desk-card" aria-labelledby="sec-exports">
              <h2 id="sec-exports" className="desk-card-title">
                {ui.exportsTitle}
              </h2>
              <div className="export-stack">
                <button
                  type="button"
                  className="desk-btn desk-btn--outline desk-btn--block"
                  disabled={props.exportDocxBusy || anyBusy}
                  onClick={props.onExportDocx}
                >
                  {props.exportDocxBusy ? ui.exportWordBusy : ui.exportWord}
                </button>
                {props.exportDocxError ? (
                  <div className="desk-alert desk-alert--danger" role="alert">
                    {props.exportDocxError}
                  </div>
                ) : null}

                <div className="onedrive-status">
                  <span className="side-label">{ui.oneDriveStatusLabel}</span>
                  <span className={`status-pill${item.onedriveItemId ? " status-pill--ok" : ""}`}>
                    {item.onedriveItemId ? ui.oneDriveExported : ui.oneDriveNotExported}
                  </span>
                </div>
                {item.onedriveItemId && item.onedriveWebUrl ? (
                  <a href={item.onedriveWebUrl} className="desk-link" target="_blank" rel="noopener noreferrer">
                    {ui.openInOneDrive}
                  </a>
                ) : null}
                {item.onedriveItemId ? (
                  <button
                    type="button"
                    className="desk-btn desk-btn--outline desk-btn--block"
                    disabled={props.refreshOneDriveBusy || props.exportOneDriveBusy || anyBusy}
                    onClick={props.onRefreshOneDrive}
                  >
                    {props.refreshOneDriveBusy
                      ? ui.refreshOneDriveBusy
                      : props.refreshOneDriveDone
                        ? ui.refreshOneDriveDone
                        : ui.refreshOneDrive}
                  </button>
                ) : null}
                {props.refreshOneDriveError ? (
                  <div className="desk-alert desk-alert--danger" role="alert">
                    {props.refreshOneDriveError}
                  </div>
                ) : null}

                <button
                  type="button"
                  className="desk-btn desk-btn--outline desk-btn--block"
                  disabled={props.exportOneDriveBusy || props.refreshOneDriveBusy || anyBusy}
                  onClick={props.onExportOneDrive}
                >
                  {props.exportOneDriveBusy
                    ? ui.exportOneDriveBusy
                    : props.exportOneDriveDone
                      ? ui.exportOneDriveDone
                      : ui.exportOneDrive}
                </button>
                {props.exportOneDriveError ? (
                  <div className="desk-alert desk-alert--danger" role="alert">
                    {props.exportOneDriveError}
                  </div>
                ) : null}
                {!filing?.body?.trim() ? <p className="desk-muted desk-muted--small">{ui.exportNarrativeWarning}</p> : null}
              </div>
            </section>
          ) : null}

          {t.region || t.phone || t.alias ? (
            <section className="desk-card" aria-labelledby="sec-reporter">
              <h2 id="sec-reporter" className="desk-card-title">
                {ui.reporterCardTitle}
              </h2>
              <dl className="kv">
                {t.region ? (
                  <div>
                    <dt>{ui.reporterRegion}</dt>
                    <dd dir="auto">{t.region}</dd>
                  </div>
                ) : null}
                {t.phone ? (
                  <div>
                    <dt>{ui.reporterPhone}</dt>
                    <dd dir="ltr">{t.phone}</dd>
                  </div>
                ) : null}
                {t.alias ? (
                  <div>
                    <dt>{ui.reporterAlias}</dt>
                    <dd dir="auto">{t.alias}</dd>
                  </div>
                ) : null}
              </dl>
            </section>
          ) : null}
        </aside>
      </div>
    </>
  );
}
