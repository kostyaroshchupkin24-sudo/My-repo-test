import { loadConfig, type Env } from "./config";
import { handleRpc } from "./mcp";
import { watchdog } from "./tools";

async function sha256(s: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}
async function safeEqual(a: string, b: string) {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

async function authorized(req: Request, url: URL, env: Env): Promise<boolean> {
  if (!env.MCP_AUTH_TOKEN || env.MCP_AUTH_TOKEN.length < 32) return false; // без надёжного токена сервер закрыт
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const pathToken = url.pathname.match(/^\/mcp\/([^/]+)$/)?.[1];
  const token = bearer ?? (pathToken ? decodeURIComponent(pathToken) : null);
  return token ? safeEqual(token, env.MCP_AUTH_TOKEN) : false;
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...extra } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response("elevenlabs-caller MCP: ok\n", { headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    if (!(url.pathname === "/mcp" || url.pathname.startsWith("/mcp/"))) return new Response("Not found", { status: 404 });
    if (!(await authorized(req, url, env))) return json({ error: "unauthorized" }, 401);

    if (req.method === "GET") return new Response("SSE stream not offered", { status: 405, headers: { allow: "POST, DELETE" } });
    if (req.method === "DELETE") return new Response(null, { status: 204 }); // сессий нет (stateless)
    if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

    let body: any;
    try { body = await req.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }

    const cfg = loadConfig(env);
    if (Array.isArray(body)) {
      const out = (await Promise.all(body.map((m) => handleRpc(m, env, cfg)))).filter(Boolean);
      return out.length ? json(out) : new Response(null, { status: 202 });
    }
    const res = await handleRpc(body, env, cfg);
    return res ? json(res) : new Response(null, { status: 202 });
  },

  async scheduled(_ev: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(watchdog(env, loadConfig(env)));
  },
};
