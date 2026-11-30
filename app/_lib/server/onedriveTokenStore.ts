import "server-only";

import crypto from "node:crypto";
import { getAdminFirestore } from "@/app/_lib/server/firebaseAdmin";
import { decryptJson, encryptJson } from "@/app/_lib/server/secureTokens";

export type OneDriveOAuthTokenSet = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at: string; // ISO
  scope?: string;
  token_type?: string;
  /** Microsoft account this workspace connection belongs to (from Graph /me at connect time). */
  account_email?: string;
  account_name?: string;
  provider_user_id?: string;
  connected_at?: string; // ISO
  /** Desk uid of the owner/admin who connected it. */
  connected_by_uid?: string;
};

/** Keeps the account identity of `prev` on a refreshed token set (refresh responses carry none). */
export function withWorkspaceAccountIdentity(
  prev: OneDriveOAuthTokenSet,
  next: OneDriveOAuthTokenSet,
): OneDriveOAuthTokenSet {
  return {
    ...next,
    refresh_token: next.refresh_token ?? prev.refresh_token,
    account_email: prev.account_email,
    account_name: prev.account_name,
    provider_user_id: prev.provider_user_id,
    connected_at: prev.connected_at,
    connected_by_uid: prev.connected_by_uid,
  };
}

type StoredOneDriveTokenDoc = {
  provider: "oneDrive";
  encrypted: string;
  updatedAt: string;
};

type PendingAuthStateDoc = {
  uid: string;
  codeVerifier: string;
  createdAt: string;
};

const TOKEN_DOC_PATH = { col: "settings", doc: "integrations" } as const;
const TOKEN_FIELD = "oneDrive" as const;

export function newPkceVerifier(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export async function saveOneDriveAuthState(args: {
  state: string;
  uid: string;
  codeVerifier: string;
}): Promise<void> {
  const db = getAdminFirestore();
  const ref = db.collection("onedriveAuthStates").doc(args.state);
  const doc: PendingAuthStateDoc = {
    uid: args.uid,
    codeVerifier: args.codeVerifier,
    createdAt: new Date().toISOString(),
  };
  await ref.set(doc);
}

export async function consumeOneDriveAuthState(state: string): Promise<PendingAuthStateDoc | null> {
  const db = getAdminFirestore();
  const ref = db.collection("onedriveAuthStates").doc(state);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const data = snap.data() as Partial<PendingAuthStateDoc> | undefined;
  try {
    await ref.delete();
  } catch {
    /* ignore */
  }
  if (!data || typeof data.uid !== "string" || typeof data.codeVerifier !== "string") return null;
  return {
    uid: data.uid,
    codeVerifier: data.codeVerifier,
    createdAt: typeof data.createdAt === "string" ? data.createdAt : new Date().toISOString(),
  };
}

export async function setOneDriveTokenSet(tokenSet: OneDriveOAuthTokenSet): Promise<void> {
  const db = getAdminFirestore();
  const ref = db.collection(TOKEN_DOC_PATH.col).doc(TOKEN_DOC_PATH.doc);
  const stored: StoredOneDriveTokenDoc = {
    provider: "oneDrive",
    encrypted: encryptJson(tokenSet as unknown as Record<string, unknown>),
    updatedAt: new Date().toISOString(),
  };
  await ref.set({ [TOKEN_FIELD]: stored }, { merge: true });
}

export async function getOneDriveTokenSet(): Promise<OneDriveOAuthTokenSet | null> {
  const db = getAdminFirestore();
  const ref = db.collection(TOKEN_DOC_PATH.col).doc(TOKEN_DOC_PATH.doc);
  const snap = await ref.get();
  if (!snap.exists) return null;
  const raw = (snap.data() as Record<string, unknown> | undefined)?.[TOKEN_FIELD];
  if (!raw || typeof raw !== "object") return null;
  const doc = raw as Partial<StoredOneDriveTokenDoc>;
  if (doc.provider !== "oneDrive" || typeof doc.encrypted !== "string") return null;
  const json = decryptJson(doc.encrypted);
  if (!json || typeof json !== "object") return null;
  const o = json as Partial<OneDriveOAuthTokenSet>;
  if (typeof o.access_token !== "string" || typeof o.expires_at !== "string") return null;
  return {
    access_token: o.access_token,
    refresh_token: typeof o.refresh_token === "string" ? o.refresh_token : undefined,
    expires_in: typeof o.expires_in === "number" ? o.expires_in : undefined,
    expires_at: o.expires_at,
    scope: typeof o.scope === "string" ? o.scope : undefined,
    token_type: typeof o.token_type === "string" ? o.token_type : undefined,
    account_email: typeof o.account_email === "string" ? o.account_email : undefined,
    account_name: typeof o.account_name === "string" ? o.account_name : undefined,
    provider_user_id: typeof o.provider_user_id === "string" ? o.provider_user_id : undefined,
    connected_at: typeof o.connected_at === "string" ? o.connected_at : undefined,
    connected_by_uid: typeof o.connected_by_uid === "string" ? o.connected_by_uid : undefined,
  };
}

