// Retain a historical workers.dev host without storage, keys, or consumers.
export default {
  fetch(req: Request, env: { ORIGIN: string; GATEWAY: Fetcher }) {
    if (new URL(req.url).origin !== env.ORIGIN)
      return new Response(null, { status: 404 });
    return env.GATEWAY.fetch(new Request(req, { redirect: "manual" }));
  },
};
