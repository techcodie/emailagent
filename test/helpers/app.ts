/** A version 2 server for tests: in-memory store, memory transport, offline AI, signed-in helpers. */
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { hashPassword } from '../../src/auth/passwords.js';
import { insertUser } from '../../src/auth/users.js';
import type { Role } from '../../src/api/contract.js';
import { loadConfig } from '../../src/config.js';
import { createRuntime, type Runtime } from '../../src/runtime.js';
import { MemoryTransport } from '../../src/send/transport.js';
import { buildServer, serverDepsFromRuntime } from '../../src/web/server.js';
import { memoryStore, testEnv } from './config.js';

export interface TestApp {
  app: FastifyInstance;
  rt: Runtime;
  transport: MemoryTransport;
}

export function testApp(overrides: Record<string, string> = {}, uiDir?: string): TestApp {
  const cfg = loadConfig(testEnv(overrides));
  const transport = new MemoryTransport();
  const rt = createRuntime({ cfg, store: memoryStore(), transport, llm: null });
  const app = buildServer(serverDepsFromRuntime(rt, uiDir ? { uiDir } : {}));
  return { app, rt, transport };
}

export const PASSWORD = 'a-long-test-password';

export async function addUser(rt: Runtime, email: string, role: Role, name = 'Anil'): Promise<number> {
  const row = insertUser(rt.store, { name, email, role, receivesApprovals: role !== 'viewer', passwordHash: await hashPassword(PASSWORD) });
  return Number(row.id);
}

/** Cookies from Set-Cookie headers, as one Cookie header value. */
export function cookieHeader(res: LightMyRequestResponse, previous = ''): string {
  const jar = new Map<string, string>();
  for (const part of previous.split(';').map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    jar.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const raw = res.headers['set-cookie'];
  const lines = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const line of lines) {
    const [pair] = line.split(';');
    const eq = (pair ?? '').indexOf('=');
    const name = (pair ?? '').slice(0, eq);
    const value = (pair ?? '').slice(eq + 1);
    if (/Max-Age=0/.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

export interface Browser {
  cookie: string;
  csrf: string;
  get(url: string): Promise<LightMyRequestResponse>;
  post(url: string, body?: unknown, method?: 'POST' | 'PUT' | 'PATCH' | 'DELETE'): Promise<LightMyRequestResponse>;
}

/** A browser that keeps cookies and the CSRF token, like the app does. */
export async function browser(app: FastifyInstance): Promise<Browser> {
  const b: Browser = {
    cookie: '',
    csrf: '',
    async get(url) {
      const res = await app.inject({ method: 'GET', url, headers: b.cookie ? { cookie: b.cookie } : {} });
      b.cookie = cookieHeader(res, b.cookie);
      return res;
    },
    async post(url, body = {}, method = 'POST') {
      const res = await app.inject({
        method,
        url,
        headers: { cookie: b.cookie, 'content-type': 'application/json', 'x-csrf-token': b.csrf },
        payload: JSON.stringify(body),
      });
      b.cookie = cookieHeader(res, b.cookie);
      const json = safeJson(res.body);
      if (json && typeof json === 'object' && 'csrfToken' in json && typeof json.csrfToken === 'string') b.csrf = json.csrfToken;
      return res;
    },
  };
  const session = await b.get('/api/session');
  b.csrf = (session.json() as { csrfToken: string }).csrfToken;
  return b;
}

export async function signedIn(app: FastifyInstance, email: string): Promise<Browser> {
  const b = await browser(app);
  const res = await b.post('/api/auth/login', { email, password: PASSWORD });
  if (res.statusCode !== 200) throw new Error(`sign-in failed: ${res.statusCode} ${res.body}`);
  return b;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
