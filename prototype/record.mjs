// Records what the prototype shows from a running local demo (`node scripts/competitive-local.mjs --demo`), through the public
// API and as each role, so that nobody sees more here than the server lets them see. It only reads. Emails, passwords, tokens,
// payout addresses and the text of hidden checks are left out.
//   node prototype/record.mjs /tmp/vector-competitive-…/access.json
import { mkdir, readFile, writeFile } from "node:fs/promises";

const V = "/api/marketplace/v2";
const { origin, accounts } = JSON.parse(await readFile(process.argv[2], "utf8"));
const here = new URL(".", import.meta.url);
const PEOPLE = { sponsor: "sponsor", participant: "operator-b", reviewer: "primary" };
const TEXT = /\.(md|csv|json|js|svg)$/;

async function signIn(name) {
  const response = await fetch(`${origin}/api/pilot/auth/login`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ email: `${name}@example.test`, password: accounts[0].password }) });
  const cookie = response.headers.getSetCookie().map(item => item.split(";")[0]).join("; ");
  const raw = path => fetch(origin + V + path, { headers: { cookie } });
  const own = async path => { const answer = await fetch(origin + path, { headers: { cookie } }); return answer.ok ? answer.json() : null; };
  return { own, raw, get: async path => { const answer = await raw(path); return answer.ok ? answer.json() : null; } };
}

const pick = (source, keys) => Object.fromEntries(keys.filter(key => source?.[key] !== undefined).map(key => [key, source[key]]));
const review = ({ policies: _policies, audit, candidates, ...rest }) => ({
  ...rest, audit: audit && { decisions: audit.decisions ?? [] },
  candidates: candidates.map(item => pick(item, ["id", "at", "revision", "eligibility", "metric", "outcomes"])),
});
const submission = body => ({
  ...pick(body, ["submission", "artifacts", "revisions", "supersededBy", "changeRequest", "assessments", "reviewerAssessments"]),
  submission: pick(body.submission, ["id", "taskId", "revision", "bundleHash", "createdAt"]),
  verification: pick(body.verification, ["status", "attempt"]),
  receipts: body.receipts.map(item => ({
    ...pick(item, ["attempt", "status", "results", "limitations", "replay", "evidenceHash", "bundleHash", "manifestHash", "dependencyPolicy"]),
    evaluator: pick(item.evaluator, ["id", "version", "digest"]), environment: pick(item.environment, ["boundary", "isolation", "runtime"]),
    hidden: (item.hiddenMaterials ?? []).map(file => file.name),
  })),
});
const settlement = body => ({
  ...body, events: undefined, authorization: null, authorizations: body.authorizations.map(item => pick(item, ["stage", "recordedAt"])),
  history: body.history.map(item => pick(item, ["txHash", "event", "blockNumber", "logIndex", "observedAt"])),
});

const out = { recordedAt: new Date().toISOString(), people: {}, files: {} };
await mkdir(new URL("public/recorded/", here), { recursive: true });
const sponsor = await signIn(PEOPLE.sponsor);
const { tasks } = await sponsor.get("/tasks");

async function file(key, path) {
  const response = await sponsor.raw(path);
  if (!response.ok) throw new Error(`${response.status} ${path}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (TEXT.test(key)) out.files[key] = bytes.length > 20_000 ? `${bytes.toString("utf8").split("\n").slice(0, 60).join("\n")}\n` : bytes.toString("utf8");
  else if (key.endsWith(".png")) { const name = key.replaceAll("/", "-"); await writeFile(new URL(`public/recorded/${name}`, here), bytes); out.files[key] = `/recorded/${name}`; }
}

for (const [role, name] of Object.entries(PEOPLE)) {
  const person = role === "sponsor" ? sponsor : await signIn(name);
  const [inbox, participation, appointments, notifications, open] = await Promise.all(["/inbox", "/participation", "/appointments", "/notifications", "/discovery?sort=reward&limit=20"].map(path => person.get(path)));
  const me = out.people[role] = {
    inbox: inbox.items, participation, appointments: appointments?.appointments ?? [], notifications: notifications.notifications.slice(0, 14), open: open.tasks,
    tasks: role === "sponsor" ? tasks : [], terms: {}, reviews: {}, settlements: {}, submissions: {}, proposals: {}, materials: {},
  };
  const [wallet, keys] = await Promise.all([person.own(`${V}/wallet`), person.own("/api/pilot/auth/api-tokens")]);
  me.account = { wallet: { address: wallet.address, agreements: wallet.agreements, network: pick(wallet.network, ["chainId", "name", "funds"]), token: wallet.network.token }, keys: keys.tokens.map(item => pick(item, ["id", "name", "scopes", "createdAt", "expiresAt"])) };
  await Promise.all(tasks.map(async ({ id }) => {
    const [terms, history, money, proposals, materials] = await Promise.all([`/discovery/${id}`, `/reviews/${id}/history`, `/settlements/${id}`, ...(role === "sponsor" ? [`/tasks/${id}/proposals`] : ["/none"]), `/materials/${id}`].map(path => person.get(path)));
    if (terms) me.terms[id] = terms.task;
    if (history) me.reviews[id] = review(history.review);
    if (money) me.settlements[id] = settlement(money);
    if (proposals) me.proposals[id] = proposals.proposals.map(item => pick(item, ["id", "message", "state", "createdAt", "participant", "record"]));
    if (materials) me.materials[id] = materials.materials;
    if (role === "sponsor" && !terms) me.terms[id] = (await person.get(`/tasks/${id}`))?.task ?? null;
    if (!history) return;
    const ids = new Set([...Object.keys(history.review.deliveries ?? {}), ...Object.values(history.review.revisions ?? {}).flat().map(item => item.id)]);
    for (const each of ids) { const body = await person.get(`/submissions/${each}`); if (body?.artifacts) me.submissions[each] = submission(body); }
  }));
}

// The exact bytes of each committed agreement, so that the page can compute their SHA-256 again and compare.
out.agreements = {};
for (const { id } of tasks) { const answer = await sponsor.raw(`/discovery/${id}/manifest`); if (answer.ok) out.agreements[id] = { text: await answer.text(), digest: answer.headers.get("x-vector-manifest-sha256") }; }
for (const [taskId, materials] of Object.entries(out.people.sponsor.materials)) for (const item of materials) if (!item.repository) await file(`${taskId}/${item.name}`, `/materials/${taskId}/${item.id}`);
for (const [id, { artifacts, submission: { taskId } }] of Object.entries(out.people.sponsor.submissions)) for (const item of artifacts) {
  const path = `/submissions/${id}/artifacts/${encodeURIComponent(item.name)}`;
  if (!item.change) { await file(`${id}/${item.name}`, path); continue; }
  const { files } = await sponsor.get(`${path}?view=changes`); const repository = out.people.sponsor.materials[taskId].find(each => each.repository);
  out.people.sponsor.submissions[id].changes = files;
  if (out.people.participant.submissions[id]) out.people.participant.submissions[id].changes = files;
  for (const each of files) {
    if (each.before) await file(`${id}/before/${each.path}`, `/materials/${taskId}/${repository.id}?path=${encodeURIComponent(each.path)}`);
    if (each.after) await file(`${id}/after/${each.path}`, `${path}?path=${encodeURIComponent(each.path)}`);
  }
}
const text = JSON.stringify(out, (key, value) => ["payoutAddress", "operatorId", "actorId", "workerId", "reviewerId"].includes(key) ? undefined : value);
if (/vec_ext_|@example\.test/.test(text) || text.includes(accounts[0].password)) throw new Error("The recording contains an account or a credential.");
await writeFile(new URL("public/recorded/data.json", here), text);
console.log(`${tasks.length} tasks, ${Object.keys(out.files).length} files, ${Math.round(text.length / 1024)} KB`);
