import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vectorConfig } from "../../lib/vector/model";
import { validateRuntime } from "../../lib/vector/runtime";

const digest = `sha256:${"a".repeat(64)}`;
const environment = {
  NODE_ENV: "production", VECTOR_STORAGE: "postgres", DATABASE_URL: "postgresql://vector:private-database-password@db.example/vector",
  VECTOR_APP_ORIGIN: "https://vector.example", SESSION_SECRET: "test-only-session-secret-32-characters-minimum",
  VECTOR_CHAIN_ID: "84532", VECTOR_ESCROW_ADDRESS: `0x${"1".repeat(40)}`, VECTOR_TOKEN_ADDRESS: `0x${"2".repeat(40)}`,
  VECTOR_VERIFIER_IMAGE: digest, VECTOR_POLICY_UNIT_SECONDS: "3600", VECTOR_CONFIRMATIONS: "3", VECTOR_INVITE_ONLY: "false",
  VECTOR_E2E_MODE: "false", VECTOR_ALLOW_JSON_TEST_STORAGE: "false", VECTOR_DATA_DIR: "", VECTOR_PUBLIC_RPC_URL: "",
  VECTOR_RPC_URL: "https://private-rpc.example/provider-key?secret=private-rpc-token", EMAIL_PROVIDER: "smtp", EMAIL_FROM: "Vector <sender@example.test>", SMTP_HOST: "smtp.example.test", SMTP_USER: "smtp-user", SMTP_PASSWORD: "private-smtp-password", SMTP_PORT: "587"
};
beforeEach(() => { for (const [key, value] of Object.entries(environment)) vi.stubEnv(key, value); });
afterEach(() => vi.unstubAllEnvs());

describe("canonical production runtime", () => {
  it("accepts a complete Base Sepolia PostgreSQL SMTP deployment without returning secrets", () => {
    const config = validateRuntime(); expect(config.configured).toBe(true); expect(config.inviteOnly).toBe(true);
    expect(config.runnerMode).toBe("container"); expect(config.rpcUrl).toBe("https://sepolia.base.org");
    const visible = JSON.stringify(config);
    for (const name of ["DATABASE_URL", "SESSION_SECRET", "VECTOR_RPC_URL", "SMTP_PASSWORD"] as const) expect(visible).not.toContain(environment[name]);
    expect(config).not.toHaveProperty("databaseUrl"); expect(config).not.toHaveProperty("sessionSecret");
  });
  it.each(["", "https://db.example/vector", "not-a-url", "file:///tmp/vector"])("rejects an absent or non-PostgreSQL connection %s", (value) => {
    vi.stubEnv("DATABASE_URL", value); expect(() => validateRuntime()).toThrow(/PostgreSQL/);
  });
  it.each(["json", "sqlite"])("rejects unsupported production storage %s", (value) => {
    vi.stubEnv("VECTOR_STORAGE", value); expect(() => validateRuntime()).toThrow(/PostgreSQL|VECTOR_STORAGE/);
  });
  it.each(["", "short", " ".repeat(64)])("rejects missing, short or blank session secrets", (value) => {
    vi.stubEnv("SESSION_SECRET", value); expect(() => validateRuntime()).toThrow(/SESSION_SECRET/);
  });
  it.each(["", "http://vector.example", "https://vector.example/", "https://vector.example/path", "https://user:password@vector.example", "https://vector.example?secret=key", "https://vector.example#fragment", "javascript:alert(1)"])("rejects unsafe or noncanonical production origins %s", (value) => {
    vi.stubEnv("VECTOR_APP_ORIGIN", value); expect(() => validateRuntime()).toThrow(/origin|ORIGIN|HTTPS/);
  });
  it("requires Base Sepolia, deployed contract addresses, fixed hourly policy and a verifier image", () => {
    vi.stubEnv("VECTOR_CHAIN_ID", "31337"); expect(() => validateRuntime()).toThrow(/Base Sepolia/);
    vi.stubEnv("VECTOR_CHAIN_ID", "84532"); vi.stubEnv("VECTOR_ESCROW_ADDRESS", `0x${"0".repeat(40)}`); expect(() => validateRuntime()).toThrow(/policy contracts/);
    vi.stubEnv("VECTOR_ESCROW_ADDRESS", environment.VECTOR_ESCROW_ADDRESS); vi.stubEnv("VECTOR_POLICY_UNIT_SECONDS", "1"); expect(() => validateRuntime()).toThrow(/deadline policy/);
    vi.stubEnv("VECTOR_POLICY_UNIT_SECONDS", "3600"); vi.stubEnv("VECTOR_VERIFIER_IMAGE", "development-reference"); expect(() => validateRuntime()).toThrow(/digest-pinned/);
  });
  it.each(["EMAIL_PROVIDER", "SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"])("requires SMTP setting %s", (name) => {
    vi.stubEnv(name, " "); expect(() => validateRuntime()).toThrow(/SMTP/);
  });
  it.each(["0", "-1", "65536", "1.5", "invalid"])("rejects invalid SMTP port %s", (value) => {
    vi.stubEnv("SMTP_PORT", value); expect(() => validateRuntime()).toThrow(/SMTP port/);
  });
});

describe("public bootstrap configuration", () => {
  it.each(["reference:latest", "registry.example/reference:v1", "sha256:abc", `sha256:${"A".repeat(64)}`, `${digest} --network=host`])("rejects mutable or malformed verifier identifiers %s", (image) => {
    vi.stubEnv("VECTOR_VERIFIER_IMAGE", image); expect(() => vectorConfig()).toThrow(/immutable.*digest/);
  });
  it("accepts local content-addressed image IDs and registry digests", () => {
    expect(vectorConfig().imageDigest).toBe(digest);
    vi.stubEnv("VECTOR_VERIFIER_IMAGE", `registry.example:5000/team/reference@${digest}`); expect(vectorConfig().runnerMode).toBe("container");
  });
  it.each(["javascript:alert(1)", "http://rpc.example", "https://user:password@rpc.example", "https://rpc.example?api_key=private", "https://rpc.example#private", "https://rpc.example\n", "not-a-url"])("rejects unsafe browser RPC endpoints %s", (url) => {
    vi.stubEnv("VECTOR_PUBLIC_RPC_URL", url); expect(() => vectorConfig()).toThrow(/VECTOR_PUBLIC_RPC_URL/);
  });
  it("uses only the explicitly public RPC endpoint and permits loopback HTTP solely for the local chain", () => {
    vi.stubEnv("VECTOR_PUBLIC_RPC_URL", "https://rpc.example/sepolia"); expect(vectorConfig().rpcUrl).toBe("https://rpc.example/sepolia");
    vi.stubEnv("VECTOR_PUBLIC_RPC_URL", "http://127.0.0.1:8545"); expect(() => vectorConfig()).toThrow(/VECTOR_PUBLIC_RPC_URL/);
    vi.stubEnv("VECTOR_CHAIN_ID", "31337"); expect(vectorConfig().rpcUrl).toBe("http://127.0.0.1:8545");
  });
  it.each(["0", "-1", "1.5", "101", "bad"])("rejects invalid confirmation count %s", (value) => {
    vi.stubEnv("VECTOR_CONFIRMATIONS", value); expect(() => vectorConfig()).toThrow(/Confirmation/);
  });
});

describe("explicit local browser-test exception", () => {
  function e2e() {
    for (const [key, value] of Object.entries({ VECTOR_E2E_MODE: "true", VECTOR_ALLOW_JSON_TEST_STORAGE: "true", VECTOR_STORAGE: "json", VECTOR_DATA_DIR: "/tmp/vector-isolated-browser-test", VECTOR_APP_ORIGIN: "http://127.0.0.1:3101", VECTOR_CHAIN_ID: "31337", VECTOR_VERIFIER_IMAGE: "development-reference", DATABASE_URL: "", EMAIL_PROVIDER: "log", SMTP_HOST: "", SMTP_USER: "", SMTP_PASSWORD: "" })) vi.stubEnv(key, value);
  }
  it("supports a deliberately isolated local production build while preserving authentication requirements", () => {
    e2e(); expect(validateRuntime().runnerMode).toBe("development-reference"); expect(validateRuntime().inviteOnly).toBe(true);
    vi.stubEnv("SESSION_SECRET", "short"); expect(() => validateRuntime()).toThrow(/SESSION_SECRET/);
  });
  it.each(["VECTOR_ALLOW_JSON_TEST_STORAGE", "VECTOR_DATA_DIR"])("requires explicit E2E isolation setting %s", (key) => {
    e2e(); vi.stubEnv(key, ""); expect(() => validateRuntime()).toThrow(/E2E runtime/);
  });
  it("cannot use E2E mode to disable production guards on a public origin or Base Sepolia", () => {
    e2e(); vi.stubEnv("VECTOR_APP_ORIGIN", "https://public.example"); expect(() => validateRuntime()).toThrow(/E2E runtime/);
    vi.stubEnv("VECTOR_APP_ORIGIN", "http://127.0.0.1:3101"); vi.stubEnv("VECTOR_CHAIN_ID", "84532"); expect(() => validateRuntime()).toThrow(/E2E runtime/);
  });
  it("keeps ordinary local development available without production-only integrations", () => {
    e2e(); vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("VECTOR_E2E_MODE", "false"); vi.stubEnv("SESSION_SECRET", ""); vi.stubEnv("VECTOR_APP_ORIGIN", "");
    expect(validateRuntime().chainId).toBe(31337);
  });
});
