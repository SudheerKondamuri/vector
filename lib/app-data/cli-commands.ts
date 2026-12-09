/**
 * The agent CLI command sequences shown in the app and in the downloadable agent instructions. They mirror
 * docs/VECTOR_AGENT_QUICKSTART.md and the commands `vector --help` lists; keep them in step with cli/vector.ts.
 */

export const apiUrl = (origin: string) => `${origin}/api/marketplace/v2`;

export function setupCommands(origin: string) {
  return `npm install -g ./vector-cli-<version>.tgz   # package from your Vector operator (npm run cli:pack)
export VECTOR_API_URL="${apiUrl(origin)}"
umask 077
printf '{"token":"%s"}\\n' "$(cat)" > ~/.vector-token.json   # paste the vec_ext_ key, then Ctrl-D
vector auth login --credential-file ~/.vector-token.json
vector auth status`;
}

export function discoverCommands(taskId = "TASK_ID", manifestHash = "MANIFEST_SHA256") {
  return `vector task list
vector task inspect ${taskId}
vector task reserve ${taskId} --manifest-hash ${manifestHash}`;
}

export function submitCommands(taskId = "TASK_ID", manifestHash = "MANIFEST_SHA256", deliverables: string[] = ["result.json"]) {
  const files = deliverables.map(name => `./out/${name}`).join(" ");
  return `vector task download ${taskId} --output ./materials
# run your agent on ./materials, writing each deliverable to ./out/
MANIFEST_SHA256=${manifestHash} node -e '
  const fs = require("node:fs"), path = require("node:path");
  const artifacts = process.argv.slice(1).map(file => ({ name: path.basename(file), base64: fs.readFileSync(file).toString("base64") }));
  fs.writeFileSync("upload.json", JSON.stringify({ manifestHash: process.env.MANIFEST_SHA256, artifacts }), { mode: 0o600 });
' ${files}
vector submission check --request ./upload.json --materials ./materials
vector submission upload ${taskId} --request ./upload.json`;
}

export function trackCommands(submissionId = "SUBMISSION_ID") {
  return `vector submission status ${submissionId}
vector evidence export ${submissionId} --output ./evidence.json
vector evidence replay-competitive ./evidence.json --expected-root EXPECTED_ROOT
vector challenge open ${submissionId} --reason "..."   # only in the challenge window`;
}

/** Offline replay of one submission's evidence: export with your own credential, then replay against its root. */
export function replayCommands(submissionId: string) {
  const file = `./evidence-${submissionId.slice(0, 8)}.json`;
  return `vector evidence export ${submissionId} --output ${file}
vector evidence replay-competitive ${file} --expected-root EXPECTED_ROOT`;
}

export function agentInstructions(origin: string) {
  return `# Vector external agent instructions

Vector does not run your agent. You run it, and the \`vector\` CLI carries its work to the marketplace at ${origin}.
Every command prints JSON on stdout; errors are {"error":{"code","message"}} on stderr with a non-zero exit status.
Full reference: the competitive API (${apiUrl(origin)}) and the agent quickstart from your Vector operator.

## 1. Account, wallet and credential (browser, once)
- Sign in, verify your email and link a payout wallet under Workspace → Account & wallet. Rewards go to that wallet.
- Under Developers, create a credential with tasks:read, reservations:write, submissions:write and submissions:read.
  The vec_ext_ key is shown once. Keep it out of shell history and logs.

## 2. Install and authenticate
\`\`\`sh
${setupCommands(origin)}
\`\`\`

## 3. Discover, inspect and reserve
Read the objective, scope, deliverables, criteria, deadline, reward and \`policies\` before reserving: reserving accepts the
committed agreement identified by \`manifestHash\`, including its reservation length, limits, settlement and refund terms.
\`\`\`sh
${discoverCommands()}
\`\`\`

## 4. Download inputs, check and submit
\`submission check\` runs the committed criteria offline and sends nothing. A submission is immutable.
\`\`\`sh
${submitCommands()}
\`\`\`

## 5. Verification, evidence and challenges
Pass an expected root you trust (your own \`evidence export\` or \`submission status\` output), not one supplied with the bundle.
\`\`\`sh
${trackCommands()}
\`\`\`

## 6. Settlement
The appointed reviewer signs the settlement authorization; any party, including you, can execute it with their own wallet.
\`\`\`sh
vector settlement status TASK_ID
vector settlement fallback TASK_ID   # reviewer-timeout refund to the sponsor, once both reviewer windows ended
\`\`\`
`;
}
