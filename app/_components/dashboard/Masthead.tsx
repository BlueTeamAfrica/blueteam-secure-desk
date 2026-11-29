"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { useAuth } from "@/app/_components/auth/AuthContext";
import { NotificationBell } from "@/app/_components/dashboard/NotificationBell";
import { useDashboardBranding } from "@/app/_components/dashboard/WorkspaceBrandingProvider";
import { mayAccessSettingsInUi, mayAccessTeamInUi } from "@/app/_lib/rbac";
import type { SupportedLocale } from "@/app/_lib/i18n/useLocale";
import { nameFromEmail, nameInitial } from "@/app/_lib/i18n/format";
import { getWorkspaceConfig } from "@/app/_lib/org/getWorkspaceConfig";

export function deskBasePathFor(pathname: string): string {
  return pathname.startsWith("/sudanfacts") ? "/sudanfacts" : "/dashboard";
}

/** Our product icon, shown next to the "Secure Desk" wordmark. */
export const PRODUCT_ICON_PATH = "/brand/blueteamafrica-icon.png";

/**
 * Brand pair for the ink masthead and the login bar: client logo → divider → our icon + "Secure Desk".
 * Both logos are plain <img> files (the client SVG is never inlined). The client logo is a raster
 * image with an opaque white background, so it sits on a small white rounded plate.
 * The tenant logo path is read from the static workspace config, not the Firestore branding doc.
 */
export function BrandPair({ productName, workspaceName }: { productName: string; workspaceName: string }) {
  const clientLogo = getWorkspaceConfig().branding.workspaceLogoPath;
  return (
    <>
      <span className="brand-plate">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={clientLogo} alt={workspaceName} className="brand-client-logo" height={34} />
      </span>
      <span className="mast-brand-divider" aria-hidden="true" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={PRODUCT_ICON_PATH} alt="" className="brand-product-icon" width={24} height={24} />
      <span className="mast-brand-name" lang="en" dir="ltr">
        {productName}
      </span>
    </>
  );
}

function AccountMenu() {
  const { state, signOut } = useAuth();
  const { labels } = useDashboardBranding();
  const ui = labels.deskUi;
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (state.status !== "signedInWorkspace") return null;
  // Header never shows the email: display name, else a name derived from the email's local part.
  const displayName =
    state.user.displayName?.trim() || nameFromEmail(state.user.email) || ui.teamMemberFallback;
  const roleLabel = labels.roleLabels[state.role];

  return (
    <div className="mast-account" ref={wrapRef}>
      <button
        type="button"
        className="mast-account-btn"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={`${ui.accountMenuAria}: ${displayName}, ${roleLabel}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="desk-avatar desk-avatar--mast" aria-hidden="true">
          {nameInitial(displayName)}
        </span>
        <span className="mast-account-text" aria-hidden="true">
          <span className="mast-account-name" dir="auto">{displayName}</span>
          <span className="mast-account-role">{roleLabel}</span>
        </span>
      </button>
      {open ? (
        <div className="mast-account-menu" id={menuId}>
          <button type="button" className="mast-account-item" onClick={() => void signOut()}>
            {ui.signOut}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function LocaleToggle() {
  const { labels, locale, setLocale } = useDashboardBranding();
  const ui = labels.deskUi;
  const options: { l: SupportedLocale; short: string; name: string }[] = [
    { l: "ar", short: "AR", name: ui.languageArabic },
    { l: "en", short: "EN", name: ui.languageEnglish },
  ];
  return (
    <div className="mast-locale" role="group" aria-label={ui.languageToggleAria}>
      {options.map((o) => (
        <button
          key={o.l}
          type="button"
          className={`mast-locale-btn${locale === o.l ? " is-active" : ""}`}
          aria-pressed={locale === o.l}
          aria-label={o.name}
          lang={o.l}
          onClick={() => setLocale(o.l)}
        >
          {o.short}
        </button>
      ))}
    </div>
  );
}

/**
 * Row 1 of the dark masthead — shared by every signed-in page. Page-specific row 2 content
 * (board hero, case header) is rendered by the page itself inside `.masthead-hero`.
 */
export function Masthead() {
  const { state } = useAuth();
  const { labels } = useDashboardBranding();
  const ui = labels.deskUi;
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const role = state.status === "signedInWorkspace" ? state.role : null;
  const basePath = deskBasePathFor(pathname);
  const settingsHref = basePath === "/sudanfacts" ? "/sudanfacts/settings" : "/settings";

  const onBoardRoot = pathname === basePath;
  const view = searchParams.get("view");
  const active: "pipeline" | "team" | "settings" | null = pathname.endsWith("/settings")
    ? "settings"
    : onBoardRoot && view === "team"
      ? "team"
      : pathname.startsWith(basePath)
        ? "pipeline"
        : null;

  const tabs: { key: "pipeline" | "team" | "settings"; href: string; label: string; show: boolean }[] = [
    { key: "pipeline", href: basePath, label: ui.tabPipeline, show: true },
    { key: "team", href: `${basePath}?view=team`, label: ui.tabTeam, show: !!role && mayAccessTeamInUi(role) },
    { key: "settings", href: settingsHref, label: ui.tabSettings, show: !!role && mayAccessSettingsInUi(role) },
  ];

  return (
    <header className="masthead">
      <div className="masthead-bar">
        <Link href={basePath} className="mast-brand">
          <BrandPair productName={ui.productName} workspaceName={ui.workspaceName} />
        </Link>

        <nav className="mast-tabs" aria-label={ui.mainNavAria}>
          {tabs
            .filter((t) => t.show)
            .map((t) => (
              <Link
                key={t.key}
                href={t.href}
                className={`mast-tab${active === t.key ? " is-active" : ""}`}
                aria-current={active === t.key ? "page" : undefined}
              >
                {t.label}
              </Link>
            ))}
        </nav>

        <div className="mast-end">
          <LocaleToggle />
          <NotificationBell />
          <AccountMenu />
        </div>
      </div>
    </header>
  );
}
