import finance, { type SelfHostedEnv } from "./worker";
import { handle, queue, scheduled } from "../../apps/budget/src/worker";
import type { Env as BudgetEnv, Message } from "../../apps/budget/src/server/access";

type SuiteEnv = SelfHostedEnv & {
  BUDGET_DB: D1Database;
  BUDGET_FILES: R2Bucket;
  BUDGET_JOBS: Queue<Message>;
  BUDGET_QUEUE: string;
  BUDGET_SECRET: string;
  BUDGET_PAUSE_AUTOFUNDING?: string;
};
function budget(env: SuiteEnv): BudgetEnv {
  return {
    DB: env.BUDGET_DB,
    LOGO_DEV_PUBLISHABLE_KEY: env.LOGO_DEV_PUBLISHABLE_KEY,
    FILES: env.BUDGET_FILES,
    JOBS: env.BUDGET_JOBS,
    ASSETS: env.ASSETS,
    ADMIN_KEY: env.ADMIN_KEY,
    BUDGET_SECRET: env.BUDGET_SECRET,
    BUDGET_PAUSE_AUTOFUNDING: env.BUDGET_PAUSE_AUTOFUNDING,
  };
}
function business(env: SuiteEnv): SelfHostedEnv {
  const {
    BUDGET_DB,
    BUDGET_FILES,
    BUDGET_JOBS,
    BUDGET_QUEUE,
    BUDGET_SECRET,
    BUDGET_PAUSE_AUTOFUNDING,
    ...apps
  } = env;
  return { ...apps, budgetUrl: "/budget/" };
}
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/budget")
      return new Response(null, {
        status: 308,
        headers: { Location: "/budget/" + url.search },
      });
    const discovery: Record<string, string> = {
      "/.well-known/oauth-protected-resource/budget/mcp":
        "/budget/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-authorization-server/budget":
        "/budget/.well-known/oauth-authorization-server",
    };
    if (discovery[url.pathname]) {
      url.pathname = discovery[url.pathname];
      return handle(new Request(url, req), budget(env), "/budget");
    }
    if (url.pathname.startsWith("/budget/")) {
      const request = new Request(req);
      // Only the separate Budget session participates in Budget access checks.
      const cookies = (request.headers.get("cookie") || "")
        .split(";")
        .map((x) => x.trim())
        .filter((x) =>
          /^(?:__Host-budget|local_budget|budget_consent)=/.test(x),
        );
      request.headers.set("cookie", cookies.join("; "));
      if (url.pathname !== "/budget/mcp")
        request.headers.delete("Authorization");
      return handle(request, budget(env), "/budget");
    }
    return finance.fetch(req, business(env), ctx);
  },
  scheduled(event, env, ctx) {
    return event.cron === "37 * * * *" || event.cron === "37 6,18 * * *"
      ? scheduled(budget(env))
      : finance.scheduled(event, business(env));
  },
  queue(batch, env, ctx) {
    return batch.queue === env.BUDGET_QUEUE
      ? queue(batch as MessageBatch<Message>, budget(env))
      : finance.queue(batch, business(env));
  },
} satisfies ExportedHandler<SuiteEnv, { jobId: string }>;
