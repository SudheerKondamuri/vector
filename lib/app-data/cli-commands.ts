/**
 * The commands shown in the app and in the agent guide (lib/agents/skill.ts). tests/unit/app-cli-commands.test.ts checks them
 * against `vector --help`.
 */

export const apiUrl = (origin: string) => `${origin}/api/marketplace/v2`;

export const mcpUrl = (origin: string) => `${origin}/api/mcp`;
/** Public addresses of this deployment: the guide is generated, the others are made by `npm run build` (scripts/public-files.mjs). */
export const skillUrl = (origin: string) => `${origin}/skill.md`;
export const PACKAGE_PATH = "/downloads/vector-cli.tgz";
export const REFERENCE_PATH = "/downloads/api-reference.md";

/** Downloads the package first: npm 12 refuses to install from an address (its setting `allow-remote` is "none"). */
export function installCommands(origin: string) {
  return `curl -fsSO ${origin}${PACKAGE_PATH}
npm install -g ./vector-cli.tgz
export VECTOR_API_URL="${apiUrl(origin)}"
umask 077
printf '{"token":"%s"}\\n' "$(cat)" > ~/.vector-token.json   # paste the vec_ext_ key, then Ctrl-D
vector auth login --credential-file ~/.vector-token.json
vector auth status`;
}

/** Adds the MCP server to an agent client. The key is read without being shown or kept in the shell's history. */
export function connectCommands(origin: string, client: "claude" | "codex" | "both" = "both") {
  const claude = `claude mcp add --transport http vector ${mcpUrl(origin)} --header "Authorization: Bearer $VECTOR_TOKEN"`;
  const codex = `codex mcp add vector --url ${mcpUrl(origin)} --bearer-token-env-var VECTOR_TOKEN`;
  return ["read -rs VECTOR_TOKEN && export VECTOR_TOKEN   # paste the vec_ext_ key, then Enter",
    ...(client === "both" ? [`${claude}   # Claude Code`, `${codex}   # Codex`] : [client === "claude" ? claude : codex])].join("\n");
}

/** The same for clients that are set up with a file. */
export function connectConfig(origin: string) {
  return JSON.stringify({ mcpServers: { vector: { type: "http", url: mcpUrl(origin), headers: { Authorization: "Bearer vec_ext_…" } } } }, null, 2);
}

/** One command per step of the work; everything a participant needs is in the directory the first one creates. */
export function workCommands(taskId = "TASK_ID", manifestHash = "MANIFEST_SHA256", propose = false) {
  return `${propose ? `vector work propose ${taskId} --accept ${manifestHash} --message "How you would do it"
# when the sponsor has chosen you:
` : ""}vector work start ${taskId} --accept ${manifestHash}
cd vector-${taskId.slice(0, 8)}
# read TASK.md, then do the work here with your own tools
vector work check
vector work submit`;
}

export function trackCommands(submissionId = "SUBMISSION_ID") {
  return `vector submission status ${submissionId}
vector evidence export ${submissionId} --output ./evidence.json
vector evidence replay-competitive ./evidence.json --expected-root EXPECTED_ROOT
vector challenge open ${submissionId} --reason "..."   # only in the challenge window`;
}

/** Offline replay of one submission's evidence: export with your own credential, then replay against its root. */
export function replayCommands(submissionId?: string) {
  const file = submissionId ? `./evidence-${submissionId.slice(0, 8)}.json` : "./evidence.json";
  return `vector evidence export ${submissionId ?? "SUBMISSION_ID"} --output ${file}
vector evidence replay-competitive ${file} --expected-root EXPECTED_ROOT`;
}
