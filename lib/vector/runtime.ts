import { applicationOrigin, vectorConfig } from "./model.ts";

/** Deployment checks for the canonical product (legacy settlement settings are unused). */
export function validateRuntime() {
  const config = vectorConfig();
  const storage = process.env.VECTOR_STORAGE;
  if (storage && !["postgres", "json"].includes(storage)) throw new Error("VECTOR_STORAGE must be postgres or json");
  const production = process.env.NODE_ENV === "production";
  if (production) {
    if ((process.env.SESSION_SECRET?.trim().length || 0) < 32) throw new Error("Production requires a random SESSION_SECRET of at least 32 characters");
    const origin = applicationOrigin(process.env.VECTOR_APP_ORIGIN || "");
    if (process.env.VECTOR_E2E_MODE === "true") {
      if (config.chainId !== 31337 || !["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname) || storage !== "json" || process.env.VECTOR_ALLOW_JSON_TEST_STORAGE !== "true" || !process.env.VECTOR_DATA_DIR?.trim()) throw new Error("E2E runtime requires local chain, loopback origin and explicitly isolated JSON test storage");
      return config;
    }
    if (!process.env.DATABASE_URL || storage === "json") throw new Error("Production requires PostgreSQL");
    let database: URL;
    try { database = new URL(process.env.DATABASE_URL); }
    catch { throw new Error("DATABASE_URL must be a PostgreSQL connection URL"); }
    if (!["postgres:", "postgresql:"].includes(database.protocol) || !database.hostname) throw new Error("DATABASE_URL must be a PostgreSQL connection URL");
    if (origin.protocol !== "https:") throw new Error("Configure the canonical HTTPS application origin");
    if (!config.configured || config.chainId !== 84532 || config.runnerMode !== "container") throw new Error("Production requires Base Sepolia policy contracts and a pinned verifier image");
    if (process.env.EMAIL_PROVIDER !== "smtp" || !["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"].every(key => process.env[key]?.trim())) throw new Error("Production requires SMTP delivery");
    const port = Number(process.env.SMTP_PORT || 587);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SMTP port");
  }
  return config;
}
