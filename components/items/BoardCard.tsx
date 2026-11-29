"use client";

import Link from "next/link";
import type { WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
import type { DecryptedFilingReadout } from "@/app/_lib/decryptedSubmissionReadout";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
import { daysSince, formatAge, nameInitial } from "@/app/_lib/i18n/format";
import { caseText, leadName } from "@/components/items/caseText";

/** Cases older than this many days show their age in amber. */
export const STALE_AFTER_DAYS = 7;

/**
 * Compact board card: title, one muted "reporter · age" line, and a footer with either the lead,
 * a "No lead" action, or (in Submissions) a one-word Accept button. The case ID lives on the case
 * page and in the title link's tooltip; encryption is stated once in the masthead chip.
 */
export function BoardCard({
  item,
  filing,
  caseHref,
  assignHref,
  canAccept,
  accepting,
  acceptDisabled,
  onAccept,
}: {
  item: WorkspaceCase;
  filing?: DecryptedFilingReadout;
  caseHref: string;
  /** Link that opens the existing assign flow, or null when the viewer may not assign. */
  assignHref: string | null;
  canAccept: boolean;
  accepting: boolean;
  acceptDisabled: boolean;
  onAccept: () => void;
}) {
  const { labels, locale } = useDashboardBranding();
  const ui = labels.deskUi;
  const t = caseText(item, filing, ui);
  const days = daysSince(item.createdAt);
  const age = days === null ? null : formatAge(days, ui, locale);
  const stale = days !== null && days > STALE_AFTER_DAYS;
  const lead = leadName(item);
  const showAccept = item.status === "incoming" && canAccept;

  return (
    <article className="bcard">
      <h3 className="bcard-title">
        <Link href={caseHref} className="bcard-title-link" dir="auto" title={t.ref}>
          {t.title}
        </Link>
      </h3>

      <p className="bcard-meta">
        <span className="bcard-reporter-name" dir="auto">
          {t.reporter}
        </span>
        {age ? (
          <>
            <span aria-hidden="true">·</span>
            <span className={`bcard-age${stale ? " is-stale" : ""}`}>{age}</span>
          </>
        ) : null}
      </p>

      <div className="bcard-footer">
        {showAccept ? (
          <button
            type="button"
            className="desk-btn desk-btn--ink desk-btn--compact"
            disabled={acceptDisabled}
            aria-label={accepting ? ui.accepting : ui.acceptToRawAria}
            title={ui.acceptToRawAria}
            onClick={onAccept}
          >
            {accepting ? ui.accepting : ui.acceptShort}
          </button>
        ) : lead ? (
          <span className="bcard-lead">
            <span className="desk-avatar desk-avatar--sm desk-avatar--lead" aria-hidden="true">
              {nameInitial(lead)}
            </span>
            <span className="bcard-lead-name" dir="auto">
              {lead}
            </span>
          </span>
        ) : assignHref ? (
          <Link href={assignHref} className="bcard-nolead-btn">
            {ui.noLead}
          </Link>
        ) : (
          <span className="bcard-nolead">{ui.noLead}</span>
        )}
      </div>
    </article>
  );
}
