import { randomBytes, randomUUID } from "node:crypto";
import { EXTERNAL_CREDENTIAL, MARKETPLACE_SCOPES, type MarketplaceScope } from "../marketplace-access.ts";
import { credentialsOf, reviewerLookup } from "./accounts.ts";
import { publicUser, requireSession, requireUser } from "./auth.ts";
import { PilotError } from "./errors.ts";
import { audit, getPilotStore, sha256, type MarketplaceCredential, type PilotState } from "./store.ts";
import { normalizedEmail, object, onlyKeys } from "./validation.ts";

const DAY = 86_400_000;

function requireExternal(state: PilotState, token: string, scope?: MarketplaceScope) {
  const hash = sha256(token);
  const credential = state.marketplaceCredentials.find(item => item.tokenHash === hash);
  const user = credential && state.users.find(item => item.id === credential.userId);
  if (!credential || !user || credential.revokedAt || Date.parse(credential.expiresAt) <= Date.now()) {
    throw new PilotError(401, "The marketplace credential is invalid, expired or revoked.");
  }
  if (!user.emailVerifiedAt) throw new PilotError(403, "Verify your email before using marketplace credentials.");
  if (scope && !credential.scopes.includes(scope)) throw new PilotError(403, "This credential lacks the required marketplace permission.");
  return { user: publicUser(user), credential };
}

export function requireMarketplace(state: PilotState, token: string | undefined, scope: MarketplaceScope) {
  if (token && EXTERNAL_CREDENTIAL.test(token)) return requireExternal(state, token, scope);
  return { user: requireUser(state, token), credential: undefined };
}

export async function authorizeExternalRoute(token: string | undefined, permission: MarketplaceScope | "status" | undefined) {
  if (!token || !EXTERNAL_CREDENTIAL.test(token)) return;
  const { credential } = requireExternal(await getPilotStore().read(), token, permission === "status" ? undefined : permission);
  if (!permission) throw new PilotError(403, "This action requires a human session.");
  return { id: credential.id, scopes: credential.scopes, expiresAt: credential.expiresAt };
}

function metadata(credential: MarketplaceCredential) {
  const { id, name, prefix, scopes, createdAt, expiresAt, revokedAt } = credential;
  return { id, name, prefix, scopes, createdAt, expiresAt, revokedAt };
}

export function createApiToken(value: unknown, token?: string) {
  const input = object(value);
  onlyKeys(input, ["name", "scopes", "expiresInDays"]);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) throw new PilotError(400, "Enter a credential label of up to 100 characters.");
  const scopes = input.scopes;
  if (!Array.isArray(scopes) || !scopes.length || new Set(scopes).size !== scopes.length || scopes.some(scope => !MARKETPLACE_SCOPES.includes(scope))) {
    throw new PilotError(400, "Choose one or more distinct marketplace permissions.");
  }
  const days = input.expiresInDays ?? 30;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 90) throw new PilotError(400, "Choose a lifetime from 1 to 90 days.");
  return getPilotStore().mutate(state => {
    const user = requireUser(state, token);
    if (!user.emailVerified) throw new PilotError(403, "Verify your email before creating marketplace credentials.");
    const now = Date.now();
    if (state.marketplaceCredentials.filter(item => item.userId === user.id && !item.revokedAt && Date.parse(item.expiresAt) > now).length >= 20) {
      throw new PilotError(409, "Revoke an existing credential before issuing another.");
    }
    const secret = `vec_ext_${randomBytes(32).toString("base64url")}`;
    const credential: MarketplaceCredential = {
      id: randomUUID(), userId: user.id, name, tokenHash: sha256(secret), prefix: secret.slice(0, 16), scopes,
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + days * DAY).toISOString(),
    };
    state.marketplaceCredentials.push(credential);
    audit(state, user, "", "auth.api-token-created", `Marketplace credential ${credential.id} issued with scopes ${scopes.join(", ")} until ${credential.expiresAt}.`);
    return { ...metadata(credential), token: secret };
  });
}

export async function listApiTokens(token?: string) {
  const user = await requireSession(token), own = await credentialsOf(user.id);
  if (own) return { tokens: own };
  const state = await getPilotStore().read();
  return { tokens: state.marketplaceCredentials.filter(item => item.userId === user.id).map(item => ({ ...metadata(item), lastUsedAt: null })) };
}

export function revokeApiToken(id: string, token?: string) {
  return getPilotStore().mutate(state => {
    const user = requireUser(state, token);
    const credential = state.marketplaceCredentials.find(item => item.id === id && item.userId === user.id);
    if (!credential) throw new PilotError(404, "Marketplace credential not found.");
    if (!credential.revokedAt) {
      credential.revokedAt = new Date().toISOString();
      audit(state, user, "", "auth.api-token-revoked", `Marketplace credential ${id} revoked.`);
    }
    return { revoked: true };
  });
}

export function hasReviewerGrant(state: PilotState, userId: string): boolean {
  const user = state.users.find(item => item.id === userId);
  return Boolean(user?.emailVerifiedAt && user.role !== "admin" && state.reviewerGrants.some(grant => grant.userId === userId && !grant.revokedAt));
}

/** Whether this account can be asked to review. The server looks again whenever somebody reviews. */
export const reviews = async (userId: string): Promise<boolean> => await reviewerLookup(userId) ?? hasReviewerGrant(await getPilotStore().read(), userId);

function requireAdministrator(state: PilotState, token?: string) {
  const user = requireUser(state, token);
  if (!user.emailVerified || !user.isAdmin) throw new PilotError(403, "Reviewer permissions require a platform administrator.");
  return user;
}

export async function listReviewerGrants(token?: string) {
  const state = await getPilotStore().read();
  requireAdministrator(state, token);
  return { grants: state.reviewerGrants.map(grant => ({ ...grant, email: state.users.find(user => user.id === grant.userId)?.email })) };
}

export function grantReviewer(value: unknown, token?: string) {
  const input = object(value);
  onlyKeys(input, ["email"]);
  const email = typeof input.email === "string" ? normalizedEmail(input.email) : null;
  if (!email) throw new PilotError(400, "Enter the reviewer's account email.");
  return getPilotStore().mutate(state => {
    const actor = requireAdministrator(state, token);
    const target = state.users.find(user => user.email === email);
    if (!target?.emailVerifiedAt || target.role === "admin") throw new PilotError(409, "Nobody with this address can review: there is no confirmed account, or it belongs to an administrator.");
    if (!hasReviewerGrant(state, target.id)) {
      state.reviewerGrants.push({ userId: target.id, grantedBy: actor.id, grantedAt: new Date().toISOString() });
      audit(state, actor, "", "reviewer.granted", `Reviewer authorization granted to account ${target.id}.`);
    }
    return { granted: true };
  });
}

export function revokeReviewer(userId: string, token?: string) {
  return getPilotStore().mutate(state => {
    const actor = requireAdministrator(state, token);
    const grant = state.reviewerGrants.find(item => item.userId === userId && !item.revokedAt);
    if (!grant) throw new PilotError(404, "Active reviewer authorization not found.");
    grant.revokedAt = new Date().toISOString();
    grant.revokedBy = actor.id;
    audit(state, actor, "", "reviewer.revoked", `Reviewer authorization revoked for account ${userId}.`);
    return { revoked: true };
  });
}
