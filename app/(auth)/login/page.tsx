"use client";

import { FormEvent, Suspense, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { getFirebaseAuth, signInWithEmailAndPassword } from "@/app/_lib/firebase/auth";
import { useAuth } from "@/app/_components/auth/AuthContext";
import { ShieldIcon } from "@/app/_components/dashboard/Masthead";
import { getOrgLabels } from "@/app/_lib/org/getOrgLabels";
import { applyLocaleToLabels, useLocale } from "@/app/_lib/i18n/useLocale";

/** Login sits outside the dashboard branding provider, so it resolves its own localized copy. */
function useLoginCopy() {
  const { locale, dir } = useLocale();
  const ui = useMemo(() => applyLocaleToLabels(getOrgLabels(), locale).deskUi, [locale]);
  return { ui, locale, dir };
}

function AuthBrand({ productName, workspaceName }: { productName: string; workspaceName: string }) {
  return (
    <div className="auth-brand">
      <span className="mast-brand-icon">
        <ShieldIcon />
      </span>
      <span className="mast-brand-name" lang="en" dir="ltr">
        {productName}
      </span>
      <span className="mast-brand-divider" aria-hidden="true" />
      <span className="mast-brand-workspace">{workspaceName}</span>
    </div>
  );
}

function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const {
    state: { status },
  } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { ui, locale, dir } = useLoginCopy();

  const next = searchParams.get("next") || "/dashboard";

  useEffect(() => {
    if (status === "signedInWorkspace" || status === "signedInNoRole") {
      router.replace(next);
    }
  }, [next, router, status]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const auth = getFirebaseAuth();
      await signInWithEmailAndPassword(auth, email, password);
      router.replace(next);
    } catch {
      setError(ui.loginFailed);
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-layout" dir={dir} lang={locale}>
      <AuthBrand productName={ui.productName} workspaceName={ui.workspaceName} />
      <div className="auth-card">
        <h1 className="heading-xl">{ui.loginTitle}</h1>
        <p className="subtext">{ui.loginSubtitle}</p>

        <form onSubmit={handleSubmit} className="auth-form">
          <label className="label" htmlFor="email">
            {ui.loginEmail}
          </label>
          <input
            id="email"
            className="input"
            type="email"
            dir="ltr"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={submitting}
            required
          />

          <label className="label" htmlFor="password">
            {ui.loginPassword}
          </label>
          <input
            id="password"
            className="input"
            type="password"
            dir="ltr"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={submitting}
            required
          />

          <button type="submit" className="desk-btn desk-btn--ink desk-btn--block" disabled={submitting}>
            {submitting ? ui.loginSubmitting : ui.loginSubmit}
          </button>

          {error ? (
            <div className="desk-alert desk-alert--danger" role="alert">
              {error}
            </div>
          ) : null}
        </form>
      </div>
    </main>
  );
}

function LoginFallback() {
  const { ui, locale, dir } = useLoginCopy();
  return (
    <main className="auth-layout" dir={dir} lang={locale}>
      <div className="auth-card">
        <p className="subtext" role="status">{ui.loading}</p>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginFallback />}>
      <LoginForm />
    </Suspense>
  );
}
