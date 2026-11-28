"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { CaseStatus, WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
import type { CachedCaseFiling } from "@/app/_lib/decryptedSubmissionReadout";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
import { fillTemplate, formatFullDate, formatNumber } from "@/app/_lib/i18n/format";
import { BoardCard } from "@/components/items/BoardCard";
import { LockIcon } from "@/components/items/DeskIcons";

export type BoardFilter = "all" | "needs_lead" | "mine";

/** Cards shown per column before "Show N more". */
const COLUMN_PREVIEW = 5;

export function boardFilterFromParam(raw: string | null): BoardFilter {
  if (raw === "needs_lead") return "needs_lead";
  if (raw === "mine") return "mine";
  return "all";
}

function sortForColumn(a: WorkspaceCase, b: WorkspaceCase): number {
  // Oldest first: the longest-waiting case is the one to pick up next.
  const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  return ta - tb;
}

/** Board hero (masthead row 2): date, title, two stats and the encryption chip. */
export function BoardHero({ openCount, incomingCount }: { openCount: number; incomingCount: number }) {
  const { labels, locale } = useDashboardBranding();
  const ui = labels.deskUi;
  // Rendered client-side only (the dashboard is a client tree behind auth), so no SSR date mismatch.
  const today = formatFullDate(new Date(), locale);
  return (
    <section className="masthead-hero" aria-labelledby="board-title">
      <div className="desk-container hero-inner">
        <div className="hero-main">
          <p className="hero-kicker">
            <span>{today}</span>
            <span aria-hidden="true"> · </span>
            <span>{ui.editorialDesk}</span>
          </p>
          <h1 id="board-title" className="hero-title">
            {ui.pipelineTitle}
          </h1>
        </div>
        <div className="hero-side">
          <dl className="hero-stats">
            <div className="hero-stat">
              <dt className="hero-stat-label">{ui.statOpenCases}</dt>
              <dd className="hero-stat-value">{formatNumber(openCount, locale)}</dd>
            </div>
            <div className="hero-stat">
              <dt className="hero-stat-label">{ui.statAwaitingAcceptance}</dt>
              <dd className="hero-stat-value hero-stat-value--signal">{formatNumber(incomingCount, locale)}</dd>
            </div>
          </dl>
          <span className="enc-chip">
            <LockIcon />
            {ui.encryptedChip}
          </span>
        </div>
      </div>
    </section>
  );
}

export function PipelineBoard({
  cases,
  filingByCaseId,
  filter,
  basePath,
  canAccept,
  canAssign,
  acceptingId,
  busy,
  error,
  onAccept,
}: {
  /** Cases already narrowed by the active filter. */
  cases: WorkspaceCase[];
  filingByCaseId: Record<string, CachedCaseFiling>;
  filter: BoardFilter;
  basePath: string;
  canAccept: (c: WorkspaceCase) => boolean;
  canAssign: boolean;
  acceptingId: string | null;
  busy: boolean;
  error: string | null;
  onAccept: (id: string) => void;
}) {
  const { labels, locale } = useDashboardBranding();
  const ui = labels.deskUi;
  const stageOrder = labels.workflow.stageOrder;
  const [expanded, setExpanded] = useState<Partial<Record<CaseStatus, boolean>>>({});

  const byStage = useMemo(() => {
    const m = new Map<CaseStatus, WorkspaceCase[]>();
    for (const s of stageOrder) m.set(s, []);
    for (const c of cases) m.get(c.status)?.push(c);
    for (const list of m.values()) list.sort(sortForColumn);
    return m;
  }, [cases, stageOrder]);

  const filters: { key: BoardFilter; label: string; href: string }[] = [
    { key: "all", label: ui.filterAll, href: basePath },
    { key: "needs_lead", label: ui.filterNeedsLead, href: `${basePath}?filter=needs_lead` },
    { key: "mine", label: ui.filterMine, href: `${basePath}?filter=mine` },
  ];

  return (
    <div className="desk-container board-wrap">
      <nav className="filter-chips" aria-label={ui.filtersAria}>
        {filters.map((f) => (
          <Link
            key={f.key}
            href={f.href}
            className={`filter-chip${filter === f.key ? " is-active" : ""}`}
            aria-current={filter === f.key ? "true" : undefined}
          >
            {f.label}
          </Link>
        ))}
      </nav>

      {error ? (
        <div className="desk-alert desk-alert--danger" role="alert">
          {error}
        </div>
      ) : null}

      <div className="board-scroll">
        <div className="board-columns" role="list" aria-label={ui.boardAria}>
          {stageOrder.map((stage, i) => {
            const list = byStage.get(stage) ?? [];
            const isOpen = !!expanded[stage];
            const shown = isOpen ? list : list.slice(0, COLUMN_PREVIEW);
            const hidden = list.length - shown.length;
            const headingId = `col-${stage}`;
            return (
              <section
                key={stage}
                role="listitem"
                className={`board-col board-col--${stage}`}
                aria-labelledby={headingId}
              >
                <header className="board-col-head">
                  <span className="step-badge" aria-hidden="true">
                    {formatNumber(i + 1, locale)}
                  </span>
                  <h2 id={headingId} className="board-col-name">
                    {labels.caseStatusLabels[stage]}
                  </h2>
                  <span
                    className="board-col-count"
                    aria-label={fillTemplate(ui.columnCountAria, { n: formatNumber(list.length, locale) })}
                  >
                    {formatNumber(list.length, locale)}
                  </span>
                </header>

                {list.length === 0 ? (
                  <p className="board-col-empty">{ui.columnEmpty}</p>
                ) : (
                  <div className="board-col-cards">
                    {shown.map((c) => (
                      <BoardCard
                        key={c.id}
                        item={c}
                        filing={filingByCaseId[c.id]}
                        caseHref={`${basePath}?case=${encodeURIComponent(c.id)}`}
                        assignHref={canAssign ? `${basePath}?case=${encodeURIComponent(c.id)}&assign=1` : null}
                        canAccept={canAccept(c)}
                        accepting={acceptingId === c.id}
                        acceptDisabled={busy}
                        onAccept={() => onAccept(c.id)}
                      />
                    ))}
                    {hidden > 0 || isOpen ? (
                      <button
                        type="button"
                        className="board-col-more"
                        aria-expanded={isOpen}
                        onClick={() => setExpanded((p) => ({ ...p, [stage]: !isOpen }))}
                      >
                        {isOpen && hidden === 0
                          ? ui.showFewer
                          : fillTemplate(ui.showMore, { n: formatNumber(hidden, locale) })}
                      </button>
                    ) : null}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
