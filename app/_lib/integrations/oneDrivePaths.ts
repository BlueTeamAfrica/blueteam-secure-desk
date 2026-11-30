import type { CaseStatus } from "@/app/_lib/caseWorkspaceModel";
import { getWorkspaceConfig } from "@/app/_lib/org/getWorkspaceConfig";
import type { OneDriveIntegrationConfig } from "@/app/_lib/integrations/types";

/**
 * One OneDrive path segment (a folder or file name), safe for any script, Arabic included.
 *
 * Unlike safeExportName (ASCII-only), this keeps letters in every language and only removes
 * what OneDrive rejects: \ / : * ? " < > | #, control characters, and leading/trailing dots
 * or spaces. NFC keeps Arabic letters with hamza/madda as single code points, so the same
 * name always maps to the same folder. Percent-encoding for Graph happens per segment in
 * encodeDrivePath (workspaceOneDriveGraph.ts) and in the export route.
 */
export function oneDrivePathSegment(input: string, opts?: { maxLen?: number; fallback?: string }): string {
  const maxLen = opts?.maxLen ?? 120;
  const fallback = opts?.fallback ?? "export";
  const cleaned = (input ?? "")
    .normalize("NFC")
    .replace(/[\\/:*?"<>|#\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cut = Array.from(cleaned).slice(0, Math.max(1, maxLen)).join("");
  const trimmed = cut.replace(/^[\s.]+|[\s.]+$/g, "");
  return trimmed || fallback;
}

function oneDriveConfig(): OneDriveIntegrationConfig {
  const cfg = getWorkspaceConfig().integrations.oneDrive;
  if (!cfg) throw new Error("OneDrive config (integrations.oneDrive) is not defined in workspace config.");
  return cfg;
}

/** Drive-relative root folder, from the workspace config only. */
export function oneDriveRootPath(): string {
  return oneDrivePathSegment(oneDriveConfig().rootFolderName, { maxLen: 128, fallback: "Secure Desk" });
}

/** "<root>/<stage folder>" for a case status. */
export function oneDriveStageFolderPath(status: CaseStatus): string {
  const stageName = oneDriveConfig().stageFolderMap[status];
  return `${oneDriveRootPath()}/${oneDrivePathSegment(stageName ?? status, { maxLen: 60, fallback: status })}`;
}

/** "<root>/<manual export folder>" for the case page's "Export to OneDrive" button. */
export function oneDriveManualExportFolderPath(): string {
  const name = oneDriveConfig().manualExportFolderName;
  return `${oneDriveRootPath()}/${oneDrivePathSegment(name, { maxLen: 60, fallback: "Exports" })}`;
}

/** Every stage folder path, in workflow order (used by Settings → Diagnose). */
export function oneDriveAllStageFolderPaths(): { stage: CaseStatus; path: string }[] {
  const map = oneDriveConfig().stageFolderMap;
  return (Object.keys(map) as CaseStatus[]).map((stage) => ({ stage, path: oneDriveStageFolderPath(stage) }));
}

/** Percent-encode a drive-relative path for Graph, segment by segment (slashes kept). */
export function encodeOneDrivePath(path: string): string {
  return path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}
