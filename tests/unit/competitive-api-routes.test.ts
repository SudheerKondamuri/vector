/** The scopes on the Developers page are the ones the server asks for. */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { API_ROUTES } from "../../lib/app-data/api-routes";
import { handleCompetitiveRequest } from "../../lib/competitive/http";
import { poolFor } from "../../lib/platform/database";
import { disposableSchema, person, seedPeople, testDatabaseUrl } from "../support/pg-fixture";

/** These read the body before they ask what the credential may do. */
const BODIES: Record<string, unknown> = {
  "/discovery/:taskId/proposal": { manifestHash: "a".repeat(64), message: "I would start with the failing test." },
  "/uploads": { sizeBytes: 1, sha256: "a".repeat(64) },
  "/submissions/:submissionId/retry": { reason: "The checks could not finish." },
  "/reviews/:taskId/challenge": { submissionId: randomUUID(), reason: "The recorded result does not match the evidence." },
};
const SCOPES = ["tasks:read", "reservations:write", "submissions:write", "submissions:read"] as const;

describe.skipIf(!testDatabaseUrl)("routes on the Developers page", () => {
  let database = "";
  let directory = "";
  const only = Object.fromEntries(SCOPES.map(scope => [scope, person(`routes-only-${scope.replace(":", "-")}`)]));
  const without = Object.fromEntries(SCOPES.map(scope => [scope, person(`routes-without-${scope.replace(":", "-")}`)]));
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "vector-routes-"));
    ({ database } = await disposableSchema(testDatabaseUrl!, "api_routes"));
    for (const [name, value] of Object.entries({ DATABASE_URL: database, VECTOR_STORAGE: "postgres", VECTOR_OBJECT_STORE_DIR: directory })) vi.stubEnv(name, value);
    for (const scope of SCOPES) {
      await seedPeople([only[scope]], [scope]);
      await seedPeople([without[scope]], SCOPES.filter(other => other !== scope));
    }
  });
  afterAll(async () => { vi.unstubAllEnvs(); if (database) await poolFor(database).end(); if (directory) await rm(directory, { recursive: true }); });

  it.each(API_ROUTES)("$method $path needs $scope", async ({ method, path, scope }) => {
    const url = `http://localhost/api/marketplace/v2${path.replace(/:\w+/g, () => randomUUID())}`;
    const ask = async (credential: string) => {
      const answer = await handleCompetitiveRequest(new Request(url, { method, headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(BODIES[path] ?? {}) }));
      return { status: answer.status, body: await answer.text() };
    };
    const refused = await ask(without[scope].credential);
    expect([refused.status, refused.body]).toEqual([403, expect.stringContaining("lacks the required marketplace permission")]);
    expect([200, 201, 400, 404, 409]).toContain((await ask(only[scope].credential)).status);
  });
});
