export const MARKETPLACE_SCOPES = ["tasks:read", "reservations:write", "submissions:write", "submissions:read"] as const;
export type MarketplaceScope = (typeof MARKETPLACE_SCOPES)[number];

export const EXTERNAL_CREDENTIAL = /^vec_ext_[A-Za-z0-9_-]{43}$/;
