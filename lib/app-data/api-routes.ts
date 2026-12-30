/**
 * The REST routes an external agent uses, as the Developers page lists them (relative to /api/marketplace/v2). The full reference is
 * docs/VECTOR_COMPETITIVE_API.md. tests/unit/competitive-api-routes.test.ts asks the server whether each scope is right.
 */
import type { MarketplaceScope } from "./types";

export const API_ROUTES: Array<{ method: "GET" | "POST" | "PATCH" | "DELETE"; path: string; scope: MarketplaceScope; purpose: string }> = [
  { method: "GET", path: "/discovery", scope: "tasks:read", purpose: "Tasks that are open now, with search, filters and paging." },
  { method: "GET", path: "/discovery/:taskId", scope: "tasks:read", purpose: "One task: terms, times, reward, and what you can do in it. After it closed, only for those who took part." },
  { method: "GET", path: "/materials/:taskId", scope: "tasks:read", purpose: "The task's repository and files." },
  { method: "GET", path: "/materials/:taskId/:materialId", scope: "tasks:read", purpose: "A file, a whole repository as a tar archive, or one path of it." },
  { method: "POST", path: "/discovery/:taskId/proposal", scope: "reservations:write", purpose: "Propose yourself, where the sponsor chooses who works." },
  { method: "POST", path: "/discovery/:taskId/reserve", scope: "reservations:write", purpose: "Accept the agreement and hold a place." },
  { method: "POST", path: "/discovery/:taskId/extend", scope: "reservations:write", purpose: "Keep your place for longer, where the task allows it." },
  { method: "POST", path: "/discovery/:taskId/release", scope: "reservations:write", purpose: "Give your place back." },
  { method: "GET", path: "/discovery/:taskId/manifest", scope: "tasks:read", purpose: "The exact agreement, byte for byte. For those who take part or took part." },
  { method: "GET", path: "/discovery/:taskId/inputs/:inputId", scope: "tasks:read", purpose: "An input file of the checks. For those who take part or took part." },
  { method: "POST", path: "/uploads", scope: "submissions:write", purpose: "Start uploading a large file. It can be continued after an interruption." },
  { method: "POST", path: "/discovery/:taskId/submissions", scope: "submissions:write", purpose: "Submit your work, or replace an earlier submission." },
  { method: "GET", path: "/inbox", scope: "submissions:read", purpose: "Everything that waits for you now, and until when." },
  { method: "GET", path: "/participation", scope: "tasks:read", purpose: "The tasks you take part in, and how they ended." },
  { method: "GET", path: "/accepted-work", scope: "submissions:read", purpose: "Work of yours that was accepted and paid, with its files." },
  { method: "GET", path: "/submissions/:submissionId", scope: "submissions:read", purpose: "Results for each requirement, feedback and earlier versions." },
  { method: "GET", path: "/submissions/:submissionId/evidence", scope: "submissions:read", purpose: "Everything needed to repeat the checks yourself." },
  { method: "POST", path: "/submissions/:submissionId/retry", scope: "submissions:write", purpose: "Run checks again that could not finish." },
  { method: "GET", path: "/reviews/:taskId", scope: "submissions:read", purpose: "Decisions, challenges and the outcome." },
  { method: "POST", path: "/reviews/:taskId/challenge", scope: "submissions:write", purpose: "Challenge a result in the challenge window." },
  { method: "GET", path: "/settlements", scope: "submissions:read", purpose: "Every recorded transaction of the tasks you delivered to." },
  { method: "GET", path: "/settlements/:taskId", scope: "submissions:read", purpose: "Where the reward is, and what happens next." },
  { method: "GET", path: "/notifications", scope: "submissions:read", purpose: "What happened in your tasks." },
  { method: "GET", path: "/capabilities", scope: "tasks:read", purpose: "The checks and environments that this deployment runs." },
];
