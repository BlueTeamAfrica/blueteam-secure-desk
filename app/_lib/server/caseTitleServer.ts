import "server-only";

import type { WorkspaceCase } from "@/app/_lib/caseWorkspaceModel";
import { extractDecryptedFiling } from "@/app/_lib/decryptedSubmissionReadout";
import { getRealSubmissionTitle, getSubmissionDisplay } from "@/app/_lib/items/getSubmissionDisplay";
import { decryptEncryptedPayloadFieldToJson } from "@/app/_lib/server/decryptEncryptedPayload";

/**
 * The case's story title, resolved server-side exactly like the case page: decrypt the payload
 * (if any), extract the filing, then pick the display title. Returns null when the payload can't
 * be read or only a placeholder title exists — callers then fall back to the case reference.
 * Never logs the title or any payload content.
 */
export function resolveCaseTitleServer(workspaceCase: WorkspaceCase): string | null {
  let decryptedFiling: ReturnType<typeof extractDecryptedFiling> | undefined;
  const enc = workspaceCase.encryptedPayload?.trim();
  if (enc) {
    try {
      decryptedFiling = extractDecryptedFiling(decryptEncryptedPayloadFieldToJson(enc));
    } catch {
      decryptedFiling = undefined;
    }
  }
  try {
    return getRealSubmissionTitle(getSubmissionDisplay({ submission: workspaceCase, decryptedFiling }));
  } catch {
    return null;
  }
}
