// Hosted mode: Streamable HTTP at /mcp. Supabase Auth is the OAuth authorization server;
// this is the resource server. Every request is verified and runs as the token's captain.
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { admin, createServer, runAs } from './tools.js';
import { AuthError, RateLimiter, authConfig, bearerToken, requireCaptain, verifyToken } from './auth.js';

const MAX_BODY = 1_000_000;
const REQUEST_TIMEOUT_MS = 30_000;

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

async function readBody(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new AuthBodyError(413, 'Request too large');
    chunks.push(c as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AuthBodyError(400, 'Invalid JSON'); }
}
class AuthBodyError extends Error { constructor(public status: number, m: string) { super(m); } }

/** Tool name from a JSON-RPC body, for logging. Arguments are never logged. */
const toolName = (b: unknown): string => {
  const m = b as { method?: string; params?: { name?: string } } | undefined;
  return m?.method === 'tools/call' ? String(m.params?.name ?? '?').slice(0, 64) : (m?.method ?? '?').slice(0, 64);
};
const log = (o: { tool: string; user: string; outcome: string }) => console.log(JSON.stringify(o));

export function startHttp(opts: { port: number; supabaseUrl: string; baseUrl: string; audience?: string; limitPerMinute?: number }) {
  const cfg = authConfig(opts.supabaseUrl, opts.audience);
  const limiter = new RateLimiter(opts.limitPerMinute ?? 60);
  const base = opts.baseUrl.replace(/\/+$/, '');
  const metadataUrl = `${base}/.well-known/oauth-protected-resource`;

  const handleMcp = async (req: IncomingMessage, res: ServerResponse) => {
    let user = '-';
    let tool = '?';
    try {
      const token = bearerToken(req.headers.authorization);
      if (!token) throw new AuthError(401, 'Sign in required');
      user = await verifyToken(token, cfg);
      if (req.method !== 'POST') return json(res, 405, { error: 'Use POST' }, { allow: 'POST' });
      if (!limiter.allow(user)) { log({ tool, user, outcome: 'rate_limited' }); return json(res, 429, { error: 'Too many requests; try again in a minute' }, { 'retry-after': '60' }); }
      const { data: profile } = await admin.from('profiles').select('id, full_name, role, status').eq('id', user).maybeSingle();
      requireCaptain(profile);
      const body = await readBody(req);
      tool = toolName(body);
      const server = createServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { void transport.close(); void server.close(); });
      await server.connect(transport);
      await runAs({ id: profile!.id, full_name: profile!.full_name }, () => transport.handleRequest(req, res, body));
      log({ tool, user, outcome: res.statusCode < 400 ? 'ok' : `http_${res.statusCode}` });
    } catch (e) {
      if (res.headersSent) return;
      if (e instanceof AuthError) {
        log({ tool, user, outcome: `denied_${e.status}` });
        return json(res, e.status, { error: e.message }, e.status === 401 ? { 'www-authenticate': `Bearer resource_metadata="${metadataUrl}"` } : {});
      }
      if (e instanceof AuthBodyError) return json(res, e.status, { error: e.message });
      log({ tool, user, outcome: 'error' });
      json(res, 500, { error: 'Internal error' });
    }
  };

  const http = createHttpServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (path === '/healthz') return json(res, 200, { ok: true });
    if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') {
      return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [cfg.issuer], bearer_methods_supported: ['header'] });
    }
    if (path === '/mcp') return void handleMcp(req, res);
    json(res, 404, { error: 'Not found' });
  });
  http.requestTimeout = REQUEST_TIMEOUT_MS;
  http.headersTimeout = 15_000;
  http.listen(opts.port, () => console.log(JSON.stringify({ msg: 'listening', port: opts.port })));
  return http;
}
