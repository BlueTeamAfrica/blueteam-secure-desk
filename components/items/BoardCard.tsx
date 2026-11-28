"use client";

import Link from "next/link";
import type { WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
import type { DecryptedFilingReadout } from "@/app/_lib/decryptedSubmissionReadout";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
import { daysSince, fillTemplate, formatAge, nameInitial } from "@/app/_lib/i18n/format";
import { caseText, leadName } from "@/components/items/caseText";
import { ClockIcon, LockIcon } from "@/components/items/DeskIcons";

/** Cases older than this many days show their age in amber. */
export const STALE_AFTER_DAYS = 7;

/** Pipeline board card. Pure display: actions are passed in by the board. */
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
  const isIncoming = item.status === "incoming";

  return (
    <article className="bcard">
      <div className="bcard-top">
        <span className="bcard-ref" dir="ltr" lang="en">
          {t.ref}
        </span>
        <span className="bcard-lock" title={ui.encryptedAria}>
          <LockIcon />
          <span className="sr-only">{ui.encryptedAria}</span>
        </span>
      </div>

      <h3 className="bcard-title">
        <Link href={caseHref} className="bcard-title-link" dir="auto">
          {t.title}
        </Link>
      </h3>

      <div className="bcard-reporter">
        <span className="desk-avatar desk-avatar--sm" aria-hidden="true">
          {t.reporterIsPlaceholder ? "?" : nameInitial(t.reporter)}
        </span>
        <span className="bcard-reporter-name" dir="auto">
          {t.reporter}
        </span>
      </div>

      <div className="bcard-footer">
        {isIncoming && canAccept ? (
          <button
            type="button"
            className="desk-btn desk-btn--ink desk-btn--block"
            disabled={acceptDisabled}
            onClick={onAccept}
          >
            {accepting ? ui.accepting : ui.acceptToRaw}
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
        ) : !isIncoming && assignHref ? (
          <Link href={assignHref} className="bcard-assign">
            {ui.assignLead}
          </Link>
        ) : !isIncoming ? (
          <span className="bcard-nolead">{ui.noLead}</span>
        ) : null}

        {age ? (
          <span
            className={`bcard-age${stale ? " is-stale" : ""}`}
            aria-label={fillTemplate(ui.ageAria, { age })}
          >
            <ClockIcon />
            <span aria-hidden="true">{age}</span>
          </span>
        ) : null}
      </div>
    </article>
  );
}
