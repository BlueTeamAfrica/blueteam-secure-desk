import { timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/app/_lib/server/supabaseAdmin";

/**
 * Daily Supabase keep-alive, invoked by Vercel Cron (see vercel.json).
 *
 * Vercel sends `Authorization: Bearer ${CRON_SECRET}`. Any other request is
 * rejected with 401. If CRON_SECRET is unset, every request is rejected.
 *
 * Does two read-only touches with the existing server-only service-role client:
 *   - storage: list at most 1 object in the `report-attachments` bucket
 *   - db:      HEAD the PostgREST root (no table access, no schema changes)
 *
 * Response and logs carry only booleans / status codes / timings, never object
 * names, metadata or error messages.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KEEPALIVE_BUCKET = "report-attachments";

function isAuthorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(header);
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

type Probe = { ok: boolean; ms: number; status?: number };

async function probeStorage(): Promise<Probe> {
  const started = Date.now();
  try {
    const { client } = getSupabaseAdmin();
    const { error } = await client.storage.from(KEEPALIVE_BUCKET).list("", { limit: 1 });
    return { ok: !error, ms: Date.now() - started };
  } catch {
    return { ok: false, ms: Date.now() - started };
  }
}

async function probeDb(): Promise<Probe> {
  const started = Date.now();
  try {
    const url = process.env.SUPABASE_URL?.trim();
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (!url || !key) return { ok: false, ms: 0 };
    const res = await fetch(`${url.replace(/\/+$/, "")}/rest/v1/`, {
      method: "HEAD",
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      cache: "no-store",
    });
    return { ok: res.ok, status: res.status, ms: Date.now() - started };
  } catch {
    return { ok: false, ms: Date.now() - started };
  }
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [storage, db] = await Promise.all([probeStorage(), probeDb()]);
  const ok = storage.ok && db.ok;

  console.log(
    `[supabase-keepalive] ok=${ok} storage.ok=${storage.ok} storage.ms=${storage.ms} db.ok=${db.ok} db.status=${db.status ?? "-"} db.ms=${db.ms}`,
  );

  return NextResponse.json({ ok, storage, db }, { status: ok ? 200 : 502 });
}
