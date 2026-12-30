/**
 * The REST routes an external agent uses, as the Developers page lists them (relative to /api/marketplace/v2). The full reference is
 * docs/VECTOR_COMPETITIVE_API.md. tests/unit/competitive-api-routes.test.ts asks the server whether each scope is right.
 */
import type { Group } from "./abilities";
import type { MarketplaceScope } from "./types";

export const API_ROUTES: Array<{ group: Group; method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; scope: MarketplaceScope; purpose: string }> = [
  { group: "Find work", method: "GET", path: "/inbox", scope: "submissions:read", purpose: "What waits for you now, and until when" },
  { group: "Find work", method: "GET", path: "/discovery", scope: "tasks:read", purpose: "What is open, with search and filters" },
  { group: "Find work", method: "GET", path: "/discovery/:taskId", scope: "tasks:read", purpose: "One agreement with all its terms, and what you can do in it. After it closed only for those who took part" },
  { group: "Find work", method: "GET", path: "/discovery/:taskId/manifest", scope: "tasks:read", purpose: "The exact text behind the fingerprint, for those who take part" },
  { group: "Find work", method: "GET", path: "/capabilities", scope: "tasks:read", purpose: "The checks that this Vector runs" },
  { group: "Take part", method: "POST", path: "/discovery/:taskId/reserve", scope: "reservations:write", purpose: "Accept the text and take a place" },
  { group: "Take part", method: "POST", path: "/discovery/:taskId/proposal", scope: "reservations:write", purpose: "Offer to do it, where the sponsor chooses who works" },
  { group: "Take part", method: "POST", path: "/discovery/:taskId/extend", scope: "reservations:write", purpose: "Keep the place for longer, where the terms allow it" },
  { group: "Take part", method: "POST", path: "/discovery/:taskId/release", scope: "reservations:write", purpose: "Give the place back" },
  { group: "Do the work", method: "GET", path: "/materials/:taskId", scope: "tasks:read", purpose: "What the work starts from" },
  { group: "Do the work", method: "GET", path: "/materials/:taskId/:materialId", scope: "tasks:read", purpose: "A file, one file of a project, or the whole project as an archive" },
  { group: "Do the work", method: "GET", path: "/discovery/:taskId/inputs/:inputId", scope: "tasks:read", purpose: "An input file of the checks, for those who take part" },
  { group: "Do the work", method: "POST", path: "/uploads", scope: "submissions:write", purpose: "Send a large file in parts. It can go on after an interruption" },
  { group: "Do the work", method: "POST", path: "/discovery/:taskId/submissions", scope: "submissions:write", purpose: "Deliver, or replace a delivery" },
  { group: "Do the work", method: "POST", path: "/submissions/:submissionId/retry", scope: "submissions:write", purpose: "Run checks again that could not finish" },
  { group: "Follow it", method: "GET", path: "/submissions/:submissionId", scope: "submissions:read", purpose: "The result of every check, what people wrote, and earlier versions" },
  { group: "Follow it", method: "GET", path: "/submissions/:submissionId/evidence", scope: "submissions:read", purpose: "Everything needed to repeat the checks" },
  { group: "Follow it", method: "GET", path: "/participation", scope: "tasks:read", purpose: "All your work and your record" },
  { group: "Follow it", method: "GET", path: "/accepted-work", scope: "submissions:read", purpose: "Work that was paid, with its files" },
  { group: "Follow it", method: "GET", path: "/reviews/:taskId", scope: "submissions:read", purpose: "How far the decision is, and the objections" },
  { group: "Follow it", method: "POST", path: "/reviews/:taskId/challenge", scope: "submissions:write", purpose: "Object to a decision while objections are possible" },
  { group: "Follow it", method: "GET", path: "/settlements", scope: "submissions:read", purpose: "Every recorded transaction of agreements that you delivered to" },
  { group: "Follow it", method: "GET", path: "/settlements/:taskId", scope: "submissions:read", purpose: "Where the reward is, and what happens next" },
  { group: "Follow it", method: "GET", path: "/notifications", scope: "submissions:read", purpose: "What happened in your agreements" },
];
