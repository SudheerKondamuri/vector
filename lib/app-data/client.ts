"use client";

import { browserWallet, type EthereumProvider } from "./browser-wallet";
import type {
  AcceptedWork,
  MoneyEntry,
  AccessTerms,
  AdapterCapability,
  AgreementDraft,
  ApiCredentialRecord,
  Appointment,
  ArtifactFormat,
  DiscoveryQuery,
  DiscoveryTask,
  FundingPlanResponse,
  FundingStatusView,
  Inbox,
  MarketplaceScope,
  NotificationItem,
  OperationPart,
  ParticipationEntry,
  PilotUser,
  Proposal,
  ReceivedProposal,
  ReservationRecord,
  ReviewView,
  ReviewerAppointment,
  ReviewerGrantRecord,
  ReviewerOption,
  SentProposal,
  SettlementTransaction,
  SettlementView,
  SetupCheck,
  SignedWallet,
  SponsoredTaskDetail,
  SponsoredTaskSummary,
  SubmissionEvidenceView,
  TaskDetail,
  TokenDisplayConfig,
  VerificationCorrection,
  WalletNetwork,
  WalletStatus,
  WorkRecord,
} from "./types";

export class VectorApiError extends Error {
  status: number;
  fields?: Record<string, string>;
  retryAfter?: number;
  /** The server's machine-readable reason, such as `revision-conflict`. */
  code?: string;

  constructor(status: number, message: string, fields?: Record<string, string>, retryAfter?: number, code?: string) {
    super(message);
    this.name = "VectorApiError";
    this.status = status;
    this.fields = fields;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

export function isServiceUnavailableError(error: unknown): boolean {
  return error instanceof VectorApiError && (error.status === 503 || error.status === 502 || error.status === 504 || error.status === 0);
}

/** What a wallet answered instead of doing it. Wallets reject with plain objects, which would otherwise reach people as "something went wrong". */
class WalletError extends Error {
  code?: number;
  constructor(cause: unknown) {
    const { code, message, stopped } = (cause ?? {}) as { code?: unknown; message?: unknown; stopped?: unknown };
    super(code === 4001 ? "You declined this in your wallet." : code === -32002 ? "Your wallet still waits for an answer to an earlier request. Open it first."
      : stopped ? String(message) : typeof message === "string" && message ? `Your wallet reported: ${message}` : "Your wallet did not do it, and gave no reason.");
    this.code = typeof code === "number" ? code : undefined;
  }
}

function getEthereumProvider(): EthereumProvider {
  if (typeof window === "undefined") {
    throw new VectorApiError(0, "Wallet actions require an interactive browser session.");
  }
  const ethereum = browserWallet();
  if (!ethereum) {
    throw new VectorApiError(0, "This browser has no wallet. Install a wallet extension, for example MetaMask, then reload this page. If you have one, check that it is switched on for this site.");
  }
  return { request: async args => {
    try { return await ethereum.request(args); } catch (error) { throw new WalletError(error); }
  } };
}

async function requestWalletAccount(ethereum: EthereumProvider): Promise<string> {
  const accounts = (await ethereum.request({ method: "eth_requestAccounts" })) as string[] | undefined;
  const address = accounts?.[0];
  if (!address) {
    throw new VectorApiError(400, "No wallet account was authorized.");
  }
  return address;
}

const connectedAccounts = async (ethereum: EthereumProvider) => ((await ethereum.request({ method: "eth_requestAccounts" })) as string[] | undefined) ?? [];

/** Opens the wallet's own dialog for choosing accounts. Not every wallet has one. */
async function chooseWalletAccounts(ethereum: EthereumProvider): Promise<void> {
  try {
    await ethereum.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
  } catch (error) {
    if ((error as WalletError).code === 4001) throw error; // The person closed it.
  }
}

/** Has one particular account sign a text. */
async function signText(address: string, message: string): Promise<string> {
  const ethereum = getEthereumProvider();
  const connected = async () => (await connectedAccounts(ethereum)).some(item => item.toLowerCase() === address.toLowerCase());
  if (!(await connected())) {
    await chooseWalletAccounts(ethereum);
    if (!(await connected())) throw new VectorApiError(400, `Switch your browser wallet to ${address} and try again.`);
  }
  return (await ethereum.request({ method: "personal_sign", params: [message, address] })) as string;
}

async function signWalletChallenge(address: string): Promise<SignedWallet> {
  const { message } = await requestJson<{ message: string }>("/api/marketplace/v2/wallet/challenge", { method: "POST", body: JSON.stringify({ address }) });
  return { address, message, signature: await signText(address, message) };
}

/** Switches the wallet to the chain, and adds it first if the wallet does not know it. */
async function ensureWalletChain(ethereum: EthereumProvider, requiredChainId: number): Promise<void> {
  const current = async () => Number.parseInt((await ethereum.request({ method: "eth_chainId" })) as string, 16);
  if (await current() === requiredChainId) return;
  const chainId = `0x${requiredChainId.toString(16)}`;
  try {
    await ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId }] });
  } catch (error) {
    if ((error as WalletError).code === 4001) throw error;
    const { network } = await vectorApi.getWallet();
    if (network?.chainId !== requiredChainId || !network.rpcUrl) throw new VectorApiError(400, `Add ${formatChainLabel(requiredChainId)} to your wallet, switch to it and try again.`);
    await ethereum.request({ method: "wallet_addEthereumChain", params: [{ chainId, chainName: network.name, rpcUrls: [network.rpcUrl],
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, ...(network.explorer ? { blockExplorerUrls: [network.explorer] } : {}) }] });
  }
  if (await current() !== requiredChainId) throw new VectorApiError(400, `Switch your wallet to ${formatChainLabel(requiredChainId)} and try again.`);
}

async function waitForTransactionReceipt(ethereum: EthereumProvider, txHash: string, timeoutMs = 90_000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const receipt = (await ethereum.request({
      method: "eth_getTransactionReceipt",
      params: [txHash],
    })) as { status?: string } | null;
    if (receipt) {
      if (receipt.status === "0x0") {
        throw new VectorApiError(400, `Transaction ${txHash} reverted on chain.`);
      }
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 1_500));
  }
}

export function isTestnetChainId(chainId: number | null | undefined): boolean {
  if (!chainId) return false;
  return chainId === 84532 || chainId === 11155111 || chainId === 31337 || chainId === 17000 || chainId === 80002;
}

export function formatChainLabel(chainId: number | null | undefined): string {
  if (!chainId) return "Not configured";
  if (chainId === 84532) return "Chain 84532 (Testnet)";
  if (chainId === 8453) return "Chain 8453";
  if (chainId === 11155111) return "Chain 11155111 (Testnet)";
  if (chainId === 31337) return "Chain 31337 (Local test network)";
  if (chainId === 1) return "Chain 1";
  return `Chain ${chainId}`;
}

export async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && typeof init.body === "string" && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      credentials: "same-origin",
      headers,
      cache: "no-store",
    });
  } catch {
    throw new VectorApiError(0, "Unable to reach the Vector server. Check your network connection and server status.");
  }

  const retryAfterHeader = response.headers.get("retry-after");
  const retryAfter = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : undefined;
  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload = isJson ? ((await response.json().catch(() => null)) as Record<string, unknown> | null) : null;

  if (!response.ok) {
    const message =
      (payload && typeof payload.error === "string" && payload.error) ||
      (response.status === 503
        ? "Service is temporarily unavailable."
        : `Request failed with status ${response.status}.`);
    const fields =
      payload && payload.fields && typeof payload.fields === "object"
        ? (payload.fields as Record<string, string>)
        : undefined;
    const code = payload && typeof payload.code === "string" ? payload.code : undefined;
    throw new VectorApiError(response.status, message, fields, Number.isFinite(retryAfter) ? retryAfter : undefined, code);
  }

  return payload as T;
}

/**
 * Committed manifests are served as their exact canonical bytes (not wrapped in JSON) with the SHA-256 digest in
 * X-Vector-Manifest-SHA256, so clients can verify the bytes they reserve or accept against.
 */
async function requestManifest(url: string): Promise<{ manifest: Record<string, unknown>; manifestHash: string; canonical: string }> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
  } catch {
    throw new VectorApiError(0, "Unable to reach the Vector server. Check your network connection and server status.");
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    const retryAfter = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
    throw new VectorApiError(response.status, payload?.error || `Request failed with status ${response.status}.`, undefined,
      Number.isFinite(retryAfter) ? retryAfter : undefined);
  }
  const canonical = await response.text();
  return { manifest: JSON.parse(canonical) as Record<string, unknown>, manifestHash: response.headers.get("x-vector-manifest-sha256") ?? "", canonical };
}

async function readBinary(url: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(url, { credentials: "same-origin", cache: "no-store" });
  } catch {
    throw new VectorApiError(0, "Unable to reach the Vector server to download this file.");
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new VectorApiError(response.status, payload?.error || `Download failed (${response.status}).`);
  }
  return response.blob();
}

async function downloadBinary(url: string, fallbackFilename: string): Promise<void> {
  const blob = await readBinary(url);
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = fallbackFilename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

/** Asks for what to sign, has the wallet sign it, and hands the signature in. The server names the wallet that must sign. */
async function signOutcome(taskId: string, action: "plan" | "announce" | "release"): Promise<void> {
  const path = `/api/marketplace/v2/settlements/${encodeURIComponent(taskId)}/${action}`;
  const plan = await requestJson<{ typedData: Record<string, unknown>; from: string }>(path, { method: "POST", body: "{}" });
  const ethereum = getEthereumProvider();
  const account = await requestWalletAccount(ethereum);
  if (account.toLowerCase() !== plan.from.toLowerCase()) {
    throw new VectorApiError(400, `Your wallet is on ${account}, but the agreement needs a signature from ${plan.from}. Switch accounts in your wallet and try again.`);
  }
  const signature = (await ethereum.request({ method: "eth_signTypedData_v4", params: [account, JSON.stringify(plan.typedData)] })) as string;
  await requestJson(path, { method: "POST", body: JSON.stringify({ signature }) });
}

async function sendSettlementTransaction(taskId: string, chainId: number, transaction: SettlementTransaction): Promise<{ txHash: string }> {
  const ethereum = getEthereumProvider();
  const from = await requestWalletAccount(ethereum);
  await ensureWalletChain(ethereum, chainId);
  const txHash = (await ethereum.request({ method: "eth_sendTransaction", params: [{ from, to: transaction.to, data: transaction.data }] })) as string;
  await waitForTransactionReceipt(ethereum, txHash);
  await requestJson(`/api/marketplace/v2/settlements/${encodeURIComponent(taskId)}/reconcile`, { method: "POST", body: "{}" });
  return { txHash };
}

export const vectorApi = {
  // ── Authentication & account lifecycle (/api/pilot/auth/*) ────────────────
  getSession(): Promise<{ user: PilotUser | null; access: AccessTerms }> {
    return requestJson("/api/pilot/auth");
  },

  login(input: { email: string; password: string }): Promise<{ user: PilotUser }> {
    return requestJson("/api/pilot/auth/login", { method: "POST", body: JSON.stringify(input) });
  },

  register(input: {
    name: string;
    email: string;
    password: string;
    invitationToken?: string;
  }): Promise<{ user: PilotUser }> {
    const payload: Record<string, string> = {
      name: input.name,
      email: input.email,
      password: input.password,
    };
    if (input.invitationToken?.trim()) {
      payload.invitationToken = input.invitationToken.trim();
    }
    return requestJson("/api/pilot/auth/register", { method: "POST", body: JSON.stringify(payload) });
  },

  async logout(): Promise<void> {
    await requestJson("/api/pilot/auth/logout", { method: "POST", body: "{}" });
  },

  async logoutAll(): Promise<void> {
    await requestJson("/api/pilot/auth/logout-all", { method: "POST", body: "{}" });
  },

  forgotPassword(email: string): Promise<{ message: string }> {
    return requestJson("/api/pilot/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) });
  },

  async resetPassword(input: { token: string; password: string }): Promise<void> {
    await requestJson("/api/pilot/auth/reset-password", { method: "POST", body: JSON.stringify(input) });
  },

  verifyEmail(token: string): Promise<{ user: PilotUser }> {
    return requestJson("/api/pilot/auth/verify-email", { method: "POST", body: JSON.stringify({ token }) });
  },

  resendVerification(): Promise<{ message: string }> {
    return requestJson("/api/pilot/auth/resend-verification", { method: "POST", body: "{}" });
  },

  createInvitation(email: string): Promise<{ email: string; token: string; expiresAt: string }> {
    return requestJson("/api/pilot/auth/invitations", { method: "POST", body: JSON.stringify({ email }) });
  },

  // ── API credentials, admin reviewer grants (/api/pilot/*) ─────────────────
  listApiCredentials(): Promise<{ tokens: ApiCredentialRecord[] }> {
    return requestJson("/api/pilot/auth/api-tokens");
  },

  createApiCredential(input: {
    name: string;
    scopes: MarketplaceScope[];
    expiresInDays: number;
  }): Promise<ApiCredentialRecord & { token: string }> {
    return requestJson("/api/pilot/auth/api-tokens", { method: "POST", body: JSON.stringify(input) });
  },

  async revokeApiCredential(id: string): Promise<void> {
    await requestJson(`/api/pilot/auth/api-tokens/${encodeURIComponent(id)}`, { method: "POST", body: "{}" });
  },

  /** How the deployment is doing. For administrators. */
  operations(): Promise<{ checkedAt: string; parts: OperationPart[] }> {
    return requestJson("/api/marketplace/v2/operations");
  },

  listReviewerGrants(): Promise<{ grants: ReviewerGrantRecord[] }> {
    return requestJson("/api/pilot/admin/reviewers");
  },

  async grantReviewer(email: string): Promise<void> {
    await requestJson("/api/pilot/admin/reviewers", { method: "POST", body: JSON.stringify({ email }) });
  },

  async revokeReviewer(userId: string): Promise<void> {
    await requestJson(`/api/pilot/admin/reviewers/${encodeURIComponent(userId)}`, { method: "DELETE", body: "{}" });
  },

  // ── Wallet (/api/marketplace/v2/wallet*) ──────────────────────────────────
  /** Has the browser wallet add the network, and switch to it. */
  addNetwork(network: WalletNetwork): Promise<void> {
    return ensureWalletChain(getEthereumProvider(), network.chainId);
  },

  /** Has the browser wallet list the token, which most wallets hide until they are told. */
  async showToken({ chainId, token }: WalletNetwork): Promise<void> {
    const ethereum = getEthereumProvider();
    await ensureWalletChain(ethereum, chainId);
    const added = await ethereum.request({ method: "wallet_watchAsset", params: { type: "ERC20", options: token } });
    if (added === false) throw new VectorApiError(400, `Your wallet did not add ${token.symbol}. Try again or enter the token address by hand.`);
  },

  getWallet(): Promise<WalletStatus> {
    return requestJson("/api/marketplace/v2/wallet");
  },

  async linkWallet(): Promise<{ address: string }> {
    const { signature } = await signWalletChallenge(await requestWalletAccount(getEthereumProvider()));
    return requestJson("/api/marketplace/v2/wallet/link", { method: "POST", body: JSON.stringify({ signature }) });
  },

  /** Has the person choose another wallet than the one in use, and sign with it. */
  async signNewWallet(inUse: string | null): Promise<SignedWallet> {
    const ethereum = getEthereumProvider();
    await chooseWalletAccounts(ethereum);
    const accounts = await connectedAccounts(ethereum);
    const address = accounts.find(item => item.toLowerCase() !== inUse?.toLowerCase());
    if (!address) throw new VectorApiError(400, "Your browser wallet is on the account that you use now. Switch it to the new account and try again.");
    return signWalletChallenge(address);
  },

  /** `currentWallet` signs as well, or the password takes its place and the change waits. */
  async replaceWallet(signed: SignedWallet, proof: { password: string } | { currentWallet: string }): Promise<{ address: string; effectiveAt: string; waits: boolean }> {
    const confirmed = "password" in proof ? proof : { currentSignature: await signText(proof.currentWallet, signed.message) };
    return requestJson("/api/marketplace/v2/wallet/replace", { method: "POST", body: JSON.stringify({ signature: signed.signature, ...confirmed }) });
  },

  cancelWalletChange(): Promise<{ cancelled: true }> {
    return requestJson("/api/marketplace/v2/wallet/cancel", { method: "POST", body: "{}" });
  },

  // ── Capabilities & Notifications ──────────────────────────────────────────
  listCapabilities(): Promise<{ adapters: AdapterCapability[]; environments: string[]; publicBrowsing: boolean; token: TokenDisplayConfig }> {
    return requestJson("/api/marketplace/v2/capabilities");
  },

  /** Every recorded transaction of the account's agreements, the newest first. */
  listTransactions({ cursor, limit = 50 }: { cursor?: string | null; limit?: number } = {}): Promise<{ transactions: MoneyEntry[]; nextCursor: string | null }> {
    return requestJson(`/api/marketplace/v2/settlements?${new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })}`);
  },

  listAcceptedWork(): Promise<{ work: AcceptedWork[]; incomplete: boolean }> {
    return requestJson("/api/marketplace/v2/accepted-work");
  },

  /** `lines`: with what the picture of every agreement needs. */
  listInbox(lines = false): Promise<Inbox> {
    return requestJson(`/api/marketplace/v2/inbox${lines ? "?lines=1" : ""}`);
  },

  listNotifications(unreadOnly = false): Promise<{ notifications: NotificationItem[] }> {
    return requestJson(`/api/marketplace/v2/notifications${unreadOnly ? "?unread=true" : ""}`);
  },

  markNotificationsRead(ids: string[]): Promise<{ marked: number }> {
    return requestJson("/api/marketplace/v2/notifications/read", {
      method: "POST",
      body: JSON.stringify({ ids }),
    });
  },

  // ── Discovery & Participation ─────────────────────────────────────────────
  /**
   * Server-side search, filters, sort and paging; pass `cursor` (the previous page's nextCursor) for the next page. A page leaves
   * out tasks that closed a moment ago. When nothing is left on it, the following ones are read as well, up to `ahead`.
   */
  async listDiscoveryTasks(query: DiscoveryQuery = {}, ahead = 3): Promise<{ tasks: DiscoveryTask[]; nextCursor: string | null }> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
    const search = params.toString();
    const page = await requestJson<{ tasks: DiscoveryTask[]; nextCursor: string | null }>(`/api/marketplace/v2/discovery${search ? `?${search}` : ""}`);
    return page.tasks.length || !page.nextCursor || !ahead ? page : vectorApi.listDiscoveryTasks({ ...query, cursor: page.nextCursor }, ahead - 1);
  },

  getDiscoveryTask(taskId: string): Promise<TaskDetail> {
    return requestJson(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}`);
  },

  reserveSlot(taskId: string, manifestHash: string): Promise<{ reservation: ReservationRecord }> {
    return requestJson(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/reserve`, {
      method: "POST",
      body: JSON.stringify({ manifestHash }),
    });
  },

  releaseSlot(taskId: string): Promise<{ released: boolean }> {
    return requestJson(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/release`, {
      method: "POST",
      body: "{}",
    });
  },

  extendSlot(taskId: string): Promise<{ reservation: ReservationRecord; extended: boolean }> {
    return requestJson(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/extend`, { method: "POST", body: "{}" });
  },

  sendProposal(taskId: string, manifestHash: string, message: string): Promise<{ proposal: Proposal }> {
    return requestJson(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/proposal`, { method: "POST", body: JSON.stringify({ manifestHash, message }) });
  },

  withdrawProposal(taskId: string): Promise<{ withdrawn: boolean }> {
    return requestJson(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/proposal`, { method: "DELETE" });
  },

  listProposals(taskId: string): Promise<{ proposals: ReceivedProposal[]; taken: boolean }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/proposals`);
  },

  decideProposal(taskId: string, input: { proposalId: string; decision: "accept" | "decline"; reply?: string }): Promise<{ decided: string }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/proposals`, { method: "POST", body: JSON.stringify(input) });
  },

  getDiscoveryManifest(taskId: string): Promise<{ manifest: Record<string, unknown>; manifestHash: string; canonical: string }> {
    return requestManifest(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/manifest`);
  },

  downloadDiscoveryInput(taskId: string, inputId: string, filename: string): Promise<void> {
    return downloadBinary(
      `/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/inputs/${encodeURIComponent(inputId)}`,
      filename,
    );
  },

  submitArtifacts(
    taskId: string,
    input: { manifestHash: string; artifacts: ({ name: string; base64: string } | { name: string; uploadId: string })[];
      /** The current submission, when this one replaces it. */ replaces?: string },
  ): Promise<{ submission: { id: string }; created: boolean }> {
    return requestJson(`/api/marketplace/v2/discovery/${encodeURIComponent(taskId)}/submissions`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  listParticipation(): Promise<{ reservations: ParticipationEntry[]; proposals: SentProposal[]; record: WorkRecord }> {
    return requestJson("/api/marketplace/v2/participation");
  },

  // ── Sponsor Task Authoring, Inputs, Commitment & Funding ──────────────────
  listSponsoredTasks(): Promise<{
    tasks: SponsoredTaskSummary[];
    settlementReady: boolean;
    /** Signs settled outcomes of new agreements. With one, a task that automatic checks decide needs no reviewers. */
    attestor: string | null;
    token: TokenDisplayConfig;
    reviewers: ReviewerOption[];
  }> {
    return requestJson("/api/marketplace/v2/tasks");
  },

  getSponsoredTask(taskId: string): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}`);
  },

  createTaskDraft(draft: AgreementDraft): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson("/api/marketplace/v2/tasks", { method: "POST", body: JSON.stringify(draft) });
  },

  updateTaskDraft(taskId: string, revision: number, draft: AgreementDraft): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      headers: { "If-Match": `"${revision}"` },
      body: JSON.stringify(draft),
    });
  },

  async attachTaskInput(
    taskId: string,
    revision: number,
    input: { name: string; format: ArtifactFormat; content: Uint8Array; hidden?: boolean },
  ): Promise<{ task: SponsoredTaskDetail }> {
    const body = new Uint8Array(input.content.byteLength);
    body.set(input.content);
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/inputs`, {
      method: "POST",
      headers: {
        "If-Match": `"${revision}"`,
        "Content-Type": "application/octet-stream",
        "X-Vector-Input-Name": input.name,
        "X-Vector-Input-Format": input.format,
        ...(input.hidden ? { "X-Vector-Input-Visibility": "hidden" } : {}),
      },
      body: new Blob([body]),
    });
  },

  /** Attaches a repository snapshot or an uploaded file. */
  attachMaterial(
    taskId: string,
    revision: number,
    material: { kind: "repository"; name: string; snapshotId: string } | { kind: "file"; name: string; uploadId: string },
  ): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/materials`, {
      method: "POST",
      headers: { "If-Match": `"${revision}"` },
      body: JSON.stringify(material),
    });
  },

  detachMaterial(taskId: string, revision: number, materialId: string): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(
      `/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/materials/${encodeURIComponent(materialId)}`,
      { method: "DELETE", headers: { "If-Match": `"${revision}"` } },
    );
  },

  removeTaskInput(taskId: string, revision: number, inputId: string): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(
      `/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/inputs/${encodeURIComponent(inputId)}`,
      { method: "DELETE", headers: { "If-Match": `"${revision}"` } },
    );
  },

  downloadTaskInput(taskId: string, inputId: string, filename: string): Promise<void> {
    return downloadBinary(
      `/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/inputs/${encodeURIComponent(inputId)}`,
      filename,
    );
  },

  /** The bytes of a file of the caller's own draft. */
  async readTaskInput(taskId: string, inputId: string): Promise<Uint8Array> {
    return new Uint8Array(await (await readBinary(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/inputs/${encodeURIComponent(inputId)}`)).arrayBuffer());
  },

  commitTask(taskId: string, revision: number): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/commit`, {
      method: "POST",
      headers: { "If-Match": `"${revision}"` },
      body: "{}",
    });
  },

  getSetupCheck(taskId: string): Promise<{ setup: SetupCheck | null }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/setup-check`);
  },

  requestSetupCheck(taskId: string, revision: number): Promise<{ setup: SetupCheck }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/setup-check`, { method: "POST", headers: { "If-Match": `"${revision}"` }, body: "{}" });
  },

  /** Starts a new draft from the work that was accepted and paid in this task. */
  startFollowUp(taskId: string): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/follow-up`, { method: "POST", body: "{}" });
  },

  /** The terms and files of an agreement as a new draft. */
  copyTask(taskId: string): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/copy`, { method: "POST", body: "{}" });
  },

  /** Deletes a draft with its text and files. */
  deleteDraft(taskId: string, revision: number): Promise<{ deleted: string }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE", headers: { "If-Match": `"${revision}"` } });
  },

  abandonTask(taskId: string): Promise<{ task: SponsoredTaskDetail }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/abandon`, {
      method: "POST",
      body: "{}",
    });
  },

  getTaskManifest(taskId: string): Promise<{ manifest: Record<string, unknown>; manifestHash: string; canonical: string }> {
    return requestManifest(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/manifest`);
  },

  getFundingStatus(taskId: string): Promise<FundingStatusView> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/funding`);
  },

  async fundTask(
    taskId: string,
    onStep?: (step: "planning" | "switching-network" | "approving" | "funding" | "confirming") => void,
  ): Promise<{ txHash: string; approvalTxHash?: string }> {
    onStep?.("planning");
    const plan = await requestJson<FundingPlanResponse>(
      `/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/funding`,
      { method: "POST", body: "{}" },
    );

    const ethereum = getEthereumProvider();
    const account = await requestWalletAccount(ethereum);
    if (plan.from && account.toLowerCase() !== plan.from.toLowerCase()) {
      throw new VectorApiError(
        400,
        `Connected wallet ${account} does not match your linked funding wallet ${plan.from}. Switch accounts in your wallet.`,
      );
    }

    onStep?.("switching-network");
    await ensureWalletChain(ethereum, plan.chainId);

    let approvalTxHash: string | undefined;
    if (plan.approval) {
      onStep?.("approving");
      approvalTxHash = (await ethereum.request({
        method: "eth_sendTransaction",
        params: [{ from: plan.from, to: plan.approval.to, data: plan.approval.data }],
      })) as string;
      await waitForTransactionReceipt(ethereum, approvalTxHash);
    }

    onStep?.("funding");
    const txHash = (await ethereum.request({
      method: "eth_sendTransaction",
      params: [{ from: plan.from, to: plan.funding.to, data: plan.funding.data }],
    })) as string;

    onStep?.("confirming");
    await waitForTransactionReceipt(ethereum, txHash);
    // Records the deposit at once. If this fails, the worker finds it a few seconds later.
    await requestJson(`/api/marketplace/v2/settlements/${encodeURIComponent(taskId)}/reconcile`, { method: "POST", body: "{}" }).catch(() => undefined);
    return { txHash, approvalTxHash };
  },

  // ── Reviewer Appointments ─────────────────────────────────────────────────
  listAppointments(): Promise<{ appointments: ReviewerAppointment[] }> {
    return requestJson("/api/marketplace/v2/appointments");
  },

  getAppointment(taskId: string): Promise<Appointment> {
    return requestJson(`/api/marketplace/v2/appointments/${encodeURIComponent(taskId)}`);
  },

  acceptAppointment(taskId: string, manifestHash: string): Promise<Appointment> {
    return requestJson(`/api/marketplace/v2/appointments/${encodeURIComponent(taskId)}`, { method: "POST", body: JSON.stringify({ manifestHash }) });
  },

  declineAppointment(taskId: string, reason: string): Promise<Appointment> {
    return requestJson(`/api/marketplace/v2/appointments/${encodeURIComponent(taskId)}/decline`, { method: "POST", body: JSON.stringify(reason.trim() ? { reason } : {}) });
  },

  // ── Submissions, Evidence, Review, Disputes, Corrections & Settlement ─────
  listTaskSubmissions(taskId: string): Promise<{ submissions: Array<Record<string, unknown>> }> {
    return requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/submissions`);
  },

  getReviewHistory(taskId: string): Promise<{ review: ReviewView; settlement: SettlementView }> {
    return requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/history`);
  },

  getSubmissionDetail(submissionId: string): Promise<SubmissionEvidenceView> {
    return requestJson(`/api/marketplace/v2/submissions/${encodeURIComponent(submissionId)}`);
  },

  exportEvidenceBundle(submissionId: string): Promise<Record<string, unknown>> {
    return requestJson(`/api/marketplace/v2/submissions/${encodeURIComponent(submissionId)}/evidence`);
  },

  downloadSubmissionArtifact(submissionId: string, artifactName: string): Promise<void> {
    return downloadBinary(
      `/api/marketplace/v2/submissions/${encodeURIComponent(submissionId)}/artifacts/${encodeURIComponent(artifactName)}`,
      artifactName,
    );
  },

  retryVerification(
    submissionId: string,
    reason: string,
  ): Promise<{ submissionId: string; round: number; status: string }> {
    return requestJson(`/api/marketplace/v2/submissions/${encodeURIComponent(submissionId)}/retry`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    });
  },

  async recordSponsorAssessment(
    taskId: string,
    input: { submissionId: string; criterion: string; outcome: "passed" | "failed"; reason: string },
  ): Promise<void> {
    await requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/assessments`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async requestChanges(taskId: string, input: { submissionId: string; message: string; criteria: string[] }): Promise<void> {
    await requestJson(`/api/marketplace/v2/tasks/${encodeURIComponent(taskId)}/change-requests`, { method: "POST", body: JSON.stringify(input) });
  },

  async nominateWinner(taskId: string, input: { submissionId: string; reason: string }): Promise<void> {
    await requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/nominate`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  openChallenge(
    taskId: string,
    input: { submissionId: string; criterion?: string; target?: { submissionId: string; criterion: string }; reason: string },
  ): Promise<{ id: string; kind: string }> {
    return requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/challenge`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async counterChallenge(taskId: string, input: { disputeId: string; reason: string }): Promise<void> {
    await requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/counter`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async recordReviewerAssessment(
    taskId: string,
    input: { submissionId: string; criterion: string; outcome: "passed" | "failed"; reason: string },
  ): Promise<void> {
    await requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/assessment`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  ruleDispute(
    taskId: string,
    input: { disputeId: string; outcome: "upheld" | "dismissed"; reason: string; basis?: VerificationCorrection["basis"] },
  ): Promise<{ recorded: boolean; effect: string }> {
    return requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/rule`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  async correctVerification(
    taskId: string,
    input: {
      submissionId: string;
      disposition: "re-execute" | "unrecoverable";
      basis: VerificationCorrection["basis"];
      reason: string;
    },
  ): Promise<void> {
    await requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/corrections`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  finalizeResolution(taskId: string, input: { reason?: string; selection?: string }): Promise<{ resolutionHash: string }> {
    return requestJson(`/api/marketplace/v2/reviews/${encodeURIComponent(taskId)}/finalize`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  },

  /** A reviewer signs the final outcome with the wallet named in the agreement. */
  signSettlementAuthorization(taskId: string): Promise<void> {
    return signOutcome(taskId, "plan");
  },

  /** The sponsor signs the final outcome so that it can be announced, where no attestor does. */
  signAnnouncement(taskId: string): Promise<void> {
    return signOutcome(taskId, "announce");
  },

  /** The sponsor has accepted work paid at once. This makes the outcome final. */
  releasePayment(taskId: string): Promise<void> {
    return signOutcome(taskId, "release");
  },

  /** Sends the transaction that the server offers now, if it is still the one the person saw. */
  async sendSettlement(taskId: string, action: NonNullable<SettlementView["next"]>["action"]): Promise<{ txHash: string }> {
    const { next, chainId } = await requestJson<SettlementView>(`/api/marketplace/v2/settlements/${encodeURIComponent(taskId)}`);
    if (next?.action !== action) throw new VectorApiError(409, "This step is not available any more. Refresh to see where the payment stands.");
    return sendSettlementTransaction(taskId, chainId, next.transaction);
  },

  reconcileSettlement(taskId: string): Promise<SettlementView> {
    return requestJson(`/api/marketplace/v2/settlements/${encodeURIComponent(taskId)}/reconcile`, {
      method: "POST",
      body: "{}",
    });
  },
};
