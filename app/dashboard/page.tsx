"use client";

import { Suspense, useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/app/_components/auth/AuthContext";
import { defaultDashboardViewForRole, isDashboardQueryViewAllowed } from "@/app/_lib/rbac";
import { normalizeSidebarView } from "@/app/_lib/caseWorkspaceModel";
import { SubmissionsList } from "@/app/(dashboard)/dashboard/SubmissionsList";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";

function SubmissionsFallback() {
  const { labels } = useDashboardBranding();
  return (
    <div className="desk-container desk-container--page">
      <p className="desk-muted" role="status">
        {labels.deskUi.loadingDesk}
      </p>
    </div>
  );
}

function DashboardContent() {
  const { state } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const sessionReady = state.status === "signedInWorkspace";
  const role = sessionReady ? state.role : null;

  useEffect(() => {
    if (!sessionReady || !role) return;
    const raw = searchParams.get("view");
    const view = normalizeSidebarView(raw);
    if (!isDashboardQueryViewAllowed(role, view)) {
      router.replace(`${pathname}?view=${defaultDashboardViewForRole(role)}`);
    }
  }, [pathname, router, searchParams, role, sessionReady]);

  return (
    <Suspense fallback={<SubmissionsFallback />}>
      <SubmissionsList sessionReady={sessionReady} role={role} />
    </Suspense>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={<SubmissionsFallback />}
    >
      <DashboardContent />
    </Suspense>
  );
}

