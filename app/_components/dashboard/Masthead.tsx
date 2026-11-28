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

export function deskBasePathFor(pathname: string): string {
  return pathname.startsWith("/sudanfacts") ? "/sudanfacts" : "/dashboard";
}

export function ShieldIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 2.5 4.5 5.4v5.9c0 4.6 3.1 8.7 7.5 10.2 4.4-1.5 7.5-5.6 7.5-10.2V5.4L12 2.5z"
        fill="currentColor"
      />
      <path d="m8.6 12.2 2.4 2.4 4.5-4.6" stroke="var(--ink)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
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
          <span className="mast-brand-icon">
            <ShieldIcon />
          </span>
          <span className="mast-brand-name" lang="en" dir="ltr">
            {ui.productName}
          </span>
          <span className="mast-brand-divider" aria-hidden="true" />
          <span className="mast-brand-workspace">{ui.workspaceName}</span>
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
