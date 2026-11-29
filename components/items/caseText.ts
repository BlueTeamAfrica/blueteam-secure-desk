import type { WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
import { referenceFromId } from "@/app/_lib/caseWorkspaceModel";
import type { DecryptedFilingReadout } from "@/app/_lib/decryptedSubmissionReadout";
import { REPORTER_NAME_FALLBACK, getSubmissionDisplay } from "@/app/_lib/items/getSubmissionDisplay";
import type { WorkspaceDeskUiLabels } from "@/app/_lib/i18n/deskUi.en";
import { nameFromEmail } from "@/app/_lib/i18n/format";

const GENERIC_TITLES = new Set(["new incoming report", "untitled field report", "untitled", "no title"]);

export type CaseText = {
  /** Stable CASE-XXXXX reference derived from the doc id (same as notifications). */
  ref: string;
  title: string;
  titleIsPlaceholder: boolean;
  reporter: string;
  reporterIsPlaceholder: boolean;
  region: string | null;
  phone: string | null;
  alias: string | null;
  body: string | null;
};

/** Localised, display-ready strings for a case. Pure — no hooks. */
export function caseText(
  c: WorkspaceCase,
  filing: DecryptedFilingReadout | undefined,
  ui: WorkspaceDeskUiLabels,
): CaseText {
  const d = getSubmissionDisplay({ submission: c, decryptedFiling: filing });
  const rawTitle = d.displayTitle.trim();
  const titleIsPlaceholder = !rawTitle || GENERIC_TITLES.has(rawTitle.toLowerCase());
  const reporterIsPlaceholder = d.displayReporterName === REPORTER_NAME_FALLBACK;
  return {
    ref: referenceFromId(c.id),
    title: titleIsPlaceholder ? ui.untitled : rawTitle,
    titleIsPlaceholder,
    reporter: reporterIsPlaceholder ? ui.reporterUnknown : d.displayReporterName,
    reporterIsPlaceholder,
    region: d.displayReporterRegion,
    phone: d.displayReporterPhone,
    alias: d.displayReporterAlias,
    body: d.displayBody,
  };
}

/** Lead display name, never an email address; null when nobody is assigned. */
export function leadName(c: WorkspaceCase): string | null {
  const raw = c.assignedOwnerName?.trim();
  if (!raw) return null;
  if (raw.includes("@") && !raw.includes(" ")) return nameFromEmail(raw);
  return raw;
}
