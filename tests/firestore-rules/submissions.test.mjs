/**
 * Firestore rules tests for /submissions. Run with: npm run test:rules
 * (starts the Firestore emulator via firebase-tools; needs Java 11+ on PATH).
 *
 * The reporter payload mirrors secure-reporter-app src/lib/submissions.ts, which is identical in
 * build 1.0.0 (2) (commit ec1dca4) and on release/reporter-build. The app writes through the
 * unauthenticated REST API; an unauthenticated SDK context is evaluated the same way by rules.
 */
import { readFileSync } from "node:fs";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, Timestamp, updateDoc } from "firebase/firestore";

const PROJECT_ID = "demo-secure-desk-rules";
let env;

/** Exactly the 18 fields the app writes (REST types mapped to SDK values). */
function appPayload(overrides = {}) {
  const now = new Date().toISOString();
  return {
    clientSubmissionId: "item-1a2b3c",
    attemptId: `item-1a2b3c-${Date.now()}`,
    itemId: "item-1a2b3c",
    workflowStatus: "queued",
    encryptedPayload: "U2FsdGVkX1+ciphertext==",
    attachments: [
      {
        id: "att-1",
        name: "photo.jpg",
        mimeType: "image/jpeg",
        size: 123456,
        storagePath: "0123456789abcdef0123456789abcdef/att-1.jpg",
        uploadedAt: Timestamp.fromDate(new Date(now)),
      },
    ],
    uploadedAt: Timestamp.fromDate(new Date(now)), // client clock, not serverTimestamp
    createdAt: now,
    updatedAt: now,
    payloadVersion: 2,
    status: "received",
    processingStatus: "new",
    reviewedAt: null,
    reviewerNote: "",
    reporterName: "Reporter Name",
    reporterRegion: "Khartoum",
    reporterPhone: "",
    reporterAlias: "",
    ...overrides,
  };
}

const anonDb = () => env.unauthenticatedContext().firestore();
const userDb = (uid) => env.authenticatedContext(uid).firestore();
const submission = (db, id = "0123456789abcdef0123456789abcdef") => doc(db, "submissions", id);

before(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8") },
  });
});

after(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "adminUsers", "admin-active"), { active: true });
    await setDoc(doc(db, "adminUsers", "admin-inactive"), { active: false });
    await setDoc(doc(db, "submissions", "existing"), appPayload());
  });
});

describe("create: reporter app payload (build 1.0.0 (2) and release/reporter-build)", () => {
  it("succeeds unauthenticated", async () => {
    await assertSucceeds(setDoc(submission(anonDb()), appPayload()));
  });
  it("succeeds with no attachments (empty list)", async () => {
    await assertSucceeds(setDoc(submission(anonDb()), appPayload({ attachments: [] })));
  });
  it("succeeds with empty optional profile strings", async () => {
    await assertSucceeds(
      setDoc(submission(anonDb()), appPayload({ reporterRegion: "", reporterPhone: "", reporterAlias: "" }))
    );
  });
  it("succeeds for every workflowStatus the app can send", async () => {
    for (const [i, s] of ["draft", "ready", "queued"].entries()) {
      await assertSucceeds(setDoc(submission(anonDb(), `wf-${i}`), appPayload({ workflowStatus: s })));
    }
  });
  it("succeeds at the size limits", async () => {
    await assertSucceeds(
      setDoc(
        submission(anonDb()),
        appPayload({
          encryptedPayload: "x".repeat(1_000_000 - 200_000), // stays under the 1 MiB doc limit with the rest
          attachments: Array.from({ length: 100 }, (_, i) => ({ id: `a${i}`, name: "f", mimeType: "image/jpeg", size: 1, storagePath: `p/${i}`, uploadedAt: Timestamp.now() })),
          reporterName: "n".repeat(500),
        })
      )
    );
  });
});

describe("create: rejected", () => {
  it("extra field", async () => {
    await assertFails(setDoc(submission(anonDb()), appPayload({ extra: "x" })));
  });
  it("missing field", async () => {
    const p = appPayload();
    delete p.reporterAlias;
    await assertFails(setDoc(submission(anonDb()), p));
  });
  for (const [field, value] of [
    ["status", "reviewed"],
    ["processingStatus", "in_review"],
    ["workflowStatus", "published"],
    ["payloadVersion", 3],
    ["reviewedAt", Timestamp.now()],
    ["reviewerNote", "approved"],
  ]) {
    it(`wrong initial ${field}`, async () => {
      await assertFails(setDoc(submission(anonDb()), appPayload({ [field]: value })));
    });
  }
  for (const field of [
    "caseStatus", "lead", "leadUid", "assignee", "assignedTo", "assigneeUid", "priority", "dueAt",
    "dueDate", "oneDriveFolderId", "onedrive", "notifiedAt", "notification", "audit", "auditLog",
  ]) {
    it(`admin/workflow field ${field}`, async () => {
      await assertFails(setDoc(submission(anonDb()), appPayload({ [field]: "x" })));
    });
  }
  it("oversized encryptedPayload", async () => {
    await assertFails(setDoc(submission(anonDb()), appPayload({ encryptedPayload: "x".repeat(1_000_001) })));
  });
  it("empty encryptedPayload", async () => {
    await assertFails(setDoc(submission(anonDb()), appPayload({ encryptedPayload: "" })));
  });
  it("attachments list over 100", async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ id: `a${i}` }));
    await assertFails(setDoc(submission(anonDb()), appPayload({ attachments: many })));
  });
  it("attachments not a list", async () => {
    await assertFails(setDoc(submission(anonDb()), appPayload({ attachments: "x" })));
  });
  it("oversized ids / dates / profile strings", async () => {
    await assertFails(setDoc(submission(anonDb(), "a"), appPayload({ clientSubmissionId: "x".repeat(129) })));
    await assertFails(setDoc(submission(anonDb(), "b"), appPayload({ createdAt: "x".repeat(65) })));
    await assertFails(setDoc(submission(anonDb(), "c"), appPayload({ reporterName: "x".repeat(501) })));
    await assertFails(setDoc(submission(anonDb(), "d"), appPayload({ reporterPhone: "x".repeat(501) })));
  });
  it("empty reporterName", async () => {
    await assertFails(setDoc(submission(anonDb()), appPayload({ reporterName: "" })));
  });
  it("wrong types", async () => {
    await assertFails(setDoc(submission(anonDb(), "a"), appPayload({ uploadedAt: new Date().toISOString() })));
    await assertFails(setDoc(submission(anonDb(), "b"), appPayload({ itemId: 42 })));
  });
  it("re-send over an existing doc is not a create (setDoc = update, denied)", async () => {
    await assertFails(setDoc(submission(anonDb(), "existing"), appPayload()));
  });
});

/**
 * The app's real write path: unauthenticated REST createDocument with documentId, body built
 * exactly like secure-reporter-app src/lib/submissions.ts:78-100 (integerValue as string,
 * timestampValue, nullValue). Re-sends must keep getting 409, which the app counts as received.
 */
function restBody(attachments) {
  const now = new Date().toISOString();
  return {
    fields: {
      clientSubmissionId: { stringValue: "item-rest" },
      attemptId: { stringValue: `item-rest-${Date.now()}` },
      itemId: { stringValue: "item-rest" },
      workflowStatus: { stringValue: "queued" },
      encryptedPayload: { stringValue: "U2FsdGVkX1+ciphertext==" },
      attachments: attachments.length
        ? {
            arrayValue: {
              values: attachments.map((a) => ({
                mapValue: {
                  fields: {
                    id: { stringValue: a.id },
                    name: { stringValue: a.name },
                    mimeType: { stringValue: a.mimeType },
                    size: { integerValue: String(a.size) },
                    storagePath: { stringValue: a.storagePath },
                    uploadedAt: { timestampValue: now },
                  },
                },
              })),
            },
          }
        : { arrayValue: {} },
      uploadedAt: { timestampValue: now },
      createdAt: { stringValue: now },
      updatedAt: { stringValue: now },
      payloadVersion: { integerValue: "2" },
      status: { stringValue: "received" },
      processingStatus: { stringValue: "new" },
      reviewedAt: { nullValue: null },
      reviewerNote: { stringValue: "" },
      reporterName: { stringValue: "Reporter Name" },
      reporterRegion: { stringValue: "Khartoum" },
      reporterPhone: { stringValue: "" },
      reporterAlias: { stringValue: "" },
    },
  };
}

async function restCreate(docId, body) {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const url = `http://${host}/v1/projects/${PROJECT_ID}/databases/(default)/documents/submissions?documentId=${docId}&key=fake-api-key`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" }, // no Authorization header, like the app
    body: JSON.stringify(body),
  });
  await res.text();
  return res.status;
}

describe("create: app REST request (unauthenticated)", () => {
  const photo = { id: "att-1", name: "photo.jpg", mimeType: "image/jpeg", size: 123456, storagePath: "abc/att-1.jpg" };
  it("succeeds with one attachment", async () => {
    const status = await restCreate("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", restBody([photo]));
    if (status !== 200) throw new Error(`expected 200, got ${status}`);
  });
  it("succeeds with no attachments", async () => {
    const status = await restCreate("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", restBody([]));
    if (status !== 200) throw new Error(`expected 200, got ${status}`);
  });
  it("re-send of the same id gets 409 ALREADY_EXISTS (app counts it as received)", async () => {
    const id = "cccccccccccccccccccccccccccccccc";
    const first = await restCreate(id, restBody([photo]));
    const second = await restCreate(id, restBody([photo]));
    if (first !== 200 || second !== 409) throw new Error(`expected 200 then 409, got ${first} then ${second}`);
  });
  it("forged admin field is refused (403)", async () => {
    const body = restBody([]);
    body.fields.caseStatus = { stringValue: "designed" };
    const status = await restCreate("dddddddddddddddddddddddddddddddd", body);
    if (status !== 403) throw new Error(`expected 403, got ${status}`);
  });
});

describe("read/update/delete unchanged", () => {
  it("active admin can read and update", async () => {
    const db = userDb("admin-active");
    await assertSucceeds(getDoc(submission(db, "existing")));
    await assertSucceeds(updateDoc(submission(db, "existing"), { caseStatus: "raw", lead: "someone" }));
  });
  it("inactive admin cannot read or update", async () => {
    const db = userDb("admin-inactive");
    await assertFails(getDoc(submission(db, "existing")));
    await assertFails(updateDoc(submission(db, "existing"), { caseStatus: "raw" }));
  });
  it("signed-in non-admin cannot read", async () => {
    await assertFails(getDoc(submission(userDb("random-user"), "existing")));
  });
  it("unauthenticated cannot read or update", async () => {
    await assertFails(getDoc(submission(anonDb(), "existing")));
    await assertFails(updateDoc(submission(anonDb(), "existing"), { status: "x" }));
  });
  it("nobody can delete", async () => {
    const { deleteDoc } = await import("firebase/firestore");
    await assertFails(deleteDoc(submission(userDb("admin-active"), "existing")));
  });
});
