"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { deskBasePathFor } from "@/app/_components/dashboard/Masthead";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";

/**
 * The old "Your queue" and "Assignments" pages are replaced by the pipeline board's filter
 * chips. Old links/bookmarks land on the board with the matching chip selected.
 */
export function QueueRedirect({ filter }: { filter: "mine" | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const { labels } = useDashboardBranding();
  useEffect(() => {
    const base = deskBasePathFor(pathname);
    router.replace(filter ? `${base}?filter=${filter}` : base);
  }, [filter, pathname, router]);
  return (
    <p className="desk-muted" role="status">
      {labels.deskUi.loadingDesk}
    </p>
  );
}
