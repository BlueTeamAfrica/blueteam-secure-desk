"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { collection, onSnapshot, orderBy, query, limit } from "firebase/firestore";
import { db } from "@/app/_lib/firebase/firestore";
import { useAuth } from "@/app/_components/auth/AuthContext";
import { getFirebaseAuth } from "@/app/_lib/firebase/auth";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
import { referenceFromId } from "@/app/_lib/caseWorkspaceModel";
import { formatNumber } from "@/app/_lib/i18n/format";
import { sanitizeNotificationTitle } from "@/app/_lib/notificationText";

/**
 * Fill a `{key}` template with React nodes. Used so case IDs and names can be wrapped in <bdi>
 * (mixed Arabic/English text otherwise reorders around Latin IDs).
 */
function renderTemplate(template: string, values: Record<string, ReactNode>): ReactNode[] {
  return template.split(/(\{\w+\})/g).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return <Fragment key={i}>{m && m[1]! in values ? values[m[1]!] : part}</Fragment>;
  });
}

type NotificationType = "assigned" | "designed" | "new_submission";

export type NotificationItem = {
  id: string;
  type: NotificationType;
  caseId: string;
  caseRef: string;
  /** Story title written by the server (already sanitised); absent on older items. */
  caseTitle?: string;
  message: string;
  actorName: string | null;
  read: boolean;
  createdAt: { seconds: number } | null;
};

function relativeTime(
  ts: { seconds: number } | null,
  nl: { relativeTimeJustNow: string; relativeTimeMinutesAgo: string; relativeTimeHoursAgo: string; relativeTimeDaysAgo: string },
): string | null {
  if (!ts) return null;
  const diffSec = Math.floor(Date.now() / 1000) - ts.seconds;
  const sub = (t: string, n: number) => t.replace("{n}", n.toString());
  if (diffSec < 60) return nl.relativeTimeJustNow;
  if (diffSec < 3600) return sub(nl.relativeTimeMinutesAgo, Math.floor(diffSec / 60));
  if (diffSec < 86400) return sub(nl.relativeTimeHoursAgo, Math.floor(diffSec / 3600));
  return sub(nl.relativeTimeDaysAgo, Math.floor(diffSec / 86400));
}

/** Older items stored an email as actorName; the bell shows names only. */
function displayableActorName(name: string | null): string | null {
  if (!name) return null;
  const t = name.trim();
  if (!t || t.includes("@")) return null;
  return t;
}

/** The bell's item list. Text is localized at display time; exported for the visual check harness. */
export function NotificationList({
  items,
  basePath,
  onNavigate,
}: {
  items: NotificationItem[];
  basePath: string;
  onNavigate: () => void;
}) {
  const { labels, locale } = useDashboardBranding();
  const nl = labels.notificationLabels;
  const ui = labels.deskUi;
  return (
    <ul className="notif-list">
      {items.length === 0 ? (
        <li className="notif-empty">{nl?.emptyState ?? "No notifications yet"}</li>
      ) : (
        items.map((n) => {
          // Text is rendered at display time from the type + data, in the reader's language.
          // The stored `message` is only a fallback for unknown types.
          const actorName = displayableActorName(n.actorName);
          const timeRaw = nl ? relativeTime(n.createdAt, nl) : null;
          const timeLine = timeRaw ? timeRaw.replace(/\d+/g, (d) => formatNumber(Number(d), locale)) : null;
          const itemClass = `notif-item${n.read ? "" : " notif-item--unread"}`;
          const ref = n.caseRef || (n.caseId ? referenceFromId(n.caseId) : "");
          // Story title when known; otherwise the case reference, as before.
          const caseTitle = sanitizeNotificationTitle(n.caseTitle);
          const titleNode = caseTitle ? (
            <bdi dir="auto" className="notif-title">
              {caseTitle}
            </bdi>
          ) : (
            <bdi dir="ltr" className="notif-id">
              {ref}
            </bdi>
          );
          const actorLine =
            actorName && nl?.byActor ? (
              <span className="notif-actor">
                {nl.byActor} <bdi>{actorName}</bdi>
              </span>
            ) : null;
          const timeNode = timeLine ? <span className="notif-time">{timeLine}</span> : null;

          if (n.type === "new_submission") {
            // Links to the board (Submissions column), not to a case.
            return (
              <li key={n.id} className={itemClass}>
                <Link href={basePath} className="notif-link" onClick={() => onNavigate()}>
                  <span className="notif-msg">{ui.bellNewSubmission}</span>
                  {timeNode}
                </Link>
              </li>
            );
          }

          const text =
            n.type === "assigned"
              ? renderTemplate(ui.bellAssigned, { title: titleNode })
              : n.type === "designed"
                ? renderTemplate(ui.bellDesigned, { title: titleNode })
                : null;
          const body = (
            <>
              <span className="notif-msg">{text ?? <bdi>{n.message}</bdi>}</span>
              {actorLine}
              {timeNode}
            </>
          );
          return (
            <li key={n.id} className={itemClass}>
              {text && n.caseId ? (
                <Link
                  href={`${basePath}?case=${encodeURIComponent(n.caseId)}`}
                  className="notif-link"
                  onClick={() => onNavigate()}
                >
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })
      )}
    </ul>
  );
}

function BellIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/>
      <path d="M13.73 21a2 2 0 0 1-3.46 0"/>
    </svg>
  );
}

export function NotificationBell() {
  const { state } = useAuth();
  const { labels } = useDashboardBranding();
  const nl = labels.notificationLabels;
  const uid = state.status === "signedInWorkspace" ? state.user.uid : null;
  const pathname = usePathname() ?? "";
  const basePath = pathname.startsWith("/sudanfacts") ? "/sudanfacts" : "/dashboard";

  const [items, setItems] = useState<NotificationItem[]>([]);
  const [open, setOpen] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const unreadCount = items.filter((n) => !n.read).length;

  // Real-time listener
  useEffect(() => {
    if (!uid) return;
    console.log(`[NotificationBell] subscribing path=notifications/{uid}/items project=${db.app.options.projectId ?? "unknown"}`);
    const q = query(
      collection(db, "notifications", uid, "items"),
      orderBy("createdAt", "desc"),
      limit(30),
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setItems(
          snap.docs.map((d) => {
            const data = d.data();
            return {
              id: d.id,
              type: data.type as NotificationType,
              caseId: typeof data.caseId === "string" ? data.caseId : "",
              caseRef: typeof data.caseRef === "string" ? data.caseRef : "",
              ...(typeof data.caseTitle === "string" ? { caseTitle: data.caseTitle } : {}),
              message: typeof data.message === "string" ? data.message : "",
              actorName: typeof data.actorName === "string" ? data.actorName : null,
              read: data.read === true,
              createdAt: data.createdAt ?? null,
            };
          }),
        );
      },
      (err) => {
        // Permission denied = Firestore rules not yet deployed; other errors are transient.
        console.error("[NotificationBell] onSnapshot error:", err.code, err.message);
      },
    );
    return unsub;
  }, [uid]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    function handle(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handle);
    return () => document.removeEventListener("mousedown", handle);
  }, [open]);

  async function handleMarkAllRead() {
    const unread = items.filter((n) => !n.read).map((n) => n.id);
    if (!unread.length || markingRead) return;
    setMarkingRead(true);
    try {
      const user = getFirebaseAuth().currentUser;
      if (!user) return;
      const token = await user.getIdToken(false);
      await fetch("/api/notifications/mark-read", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ notificationIds: unread }),
      });
    } catch {
      /* silent — Firestore snapshot will reflect truth */
    } finally {
      setMarkingRead(false);
    }
  }

  async function handleOpenBell() {
    setOpen((v) => !v);
  }

  if (!uid) return null;

  return (
    <div className="notif-bell-wrap" ref={panelRef}>
      <button
        type="button"
        className="notif-bell-btn"
        aria-label={nl?.bellAriaLabel ?? "Notifications"}
        aria-expanded={open}
        onClick={handleOpenBell}
      >
        <BellIcon />
        {unreadCount > 0 && (
          <span className="notif-bell-badge" aria-hidden="true">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="notif-panel" role="region" aria-label={nl?.bellAriaLabel ?? "Notifications"}>
          <div className="notif-panel-header">
            <span className="notif-panel-title">{nl?.bellAriaLabel ?? "Notifications"}</span>
            {unreadCount > 0 && (
              <button
                type="button"
                className="notif-mark-read-btn"
                onClick={handleMarkAllRead}
                disabled={markingRead}
              >
                {nl?.markAllRead ?? "Mark all read"}
              </button>
            )}
          </div>

          <NotificationList items={items} basePath={basePath} onNavigate={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}
