"use client";

import { Suspense, useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { CaseQueueProvider } from "@/app/_components/dashboard/CaseQueueContext";
import { useAuth } from "@/app/_components/auth/AuthContext";
import { Masthead, ShieldIcon, deskBasePathFor } from "@/app/_components/dashboard/Masthead";
import { WorkspaceBrandingProvider, useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";

function MastheadFallback() {
  const { labels } = useDashboardBranding();
  return (
    <header className="masthead">
      <div className="masthead-bar">
        <span className="mast-brand">
          <span className="mast-brand-icon">
            <ShieldIcon />
          </span>
          <span className="mast-brand-name" lang="en" dir="ltr">
            {labels.deskUi.productName}
          </span>
          <span className="mast-brand-divider" aria-hidden="true" />
          <span className="mast-brand-workspace">{labels.deskUi.workspaceName}</span>
        </span>
      </div>
    </header>
  );
}

function DashboardLayoutInner({ children }: { children: React.ReactNode }) {
  const { state } = useAuth();
  const { status } = state;
  const router = useRouter();
  const pathname = usePathname();
  const { labels, dir, locale } = useDashboardBranding();
  const ui = labels.deskUi;

  useEffect(() => {
    if (status === "signedOut") {
      const qs = typeof window !== "undefined" ? window.location.search : "";
      const next = `${pathname}${qs || ""}`;
      router.replace(`/login?next=${encodeURIComponent(next)}`);
    }
  }, [pathname, router, status]);

  if (status === "loading" || status === "signedOut") {
    return (
      <main className="auth-gate-loading" dir={dir} lang={locale}>
        <div className="auth-gate-loading-inner" role="status">
          <div className="spinner" aria-hidden="true" />
          <span>{status === "loading" ? ui.checkingAccess : ui.signingYouIn}</span>
        </div>
      </main>
    );
  }

  if (status === "signedInButUnauthorized" || status === "signedInNoRole") {
    const unauthorized = status === "signedInButUnauthorized";
    return (
      <main className="auth-layout" dir={dir} lang={locale}>
        <div className="auth-card">
          <h1 className="heading-xl">{unauthorized ? ui.accessNotEnabledTitle : ui.noRoleTitle}</h1>
          <p className="subtext">{unauthorized ? ui.accessNotEnabledBody : ui.noRoleBody}</p>
        </div>
      </main>
    );
  }

  if (status !== "signedInWorkspace") {
    return null;
  }

  // The board root (/dashboard, /sudanfacts) renders its own full-bleed masthead hero and
  // containers; every other signed-in page gets the standard page container.
  const isBoardRoot = pathname === deskBasePathFor(pathname);

  return (
    <CaseQueueProvider>
      <div className="desk-shell" dir={dir} lang={locale}>
        <a href="#desk-main" className="skip-link">
          {ui.skipToContent}
        </a>
        <Suspense fallback={<MastheadFallback />}>
          <Masthead />
        </Suspense>
        <main id="desk-main" className="desk-main" tabIndex={-1}>
          {isBoardRoot ? children : <div className="desk-container desk-container--page">{children}</div>}
        </main>
      </div>
    </CaseQueueProvider>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <WorkspaceBrandingProvider>
      <DashboardLayoutInner>{children}</DashboardLayoutInner>
    </WorkspaceBrandingProvider>
  );
}
