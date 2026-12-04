/**
 * A fresh install for tests: no .env, settings only from the database, so saving in the app
 * really changes the running config (unlike testApp, whose config is fixed).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createRuntime, type Runtime } from '../../src/runtime.js';
import { MemoryTransport } from '../../src/send/transport.js';
import { buildServer, serverDepsFromRuntime } from '../../src/web/server.js';
import { memoryStore, TEST_SECRET } from './config.js';

export interface FreshApp {
  app: FastifyInstance;
  rt: Runtime;
  transport: MemoryTransport;
}

export function freshApp(env: Record<string, string> = {}): FreshApp {
  const dir = mkdtempSync(join(tmpdir(), 'emailagent-fresh-'));
  const transport = new MemoryTransport();
  const rt = createRuntime({
    env: { DATABASE_PATH: ':memory:', TOKEN_SECRET: TEST_SECRET, DATA_DIR: dir, OUTBOX_DIR: join(dir, 'outbox'), FEATURES_FILE: join(dir, 'none.yaml'), ...env },
    store: memoryStore(),
    transport,
    llm: null,
  });
  const app = buildServer(serverDepsFromRuntime(rt));
  return { app, rt, transport };
}

export const OWNER = { name: 'Anil Kumar', email: 'owner@example.com', password: 'a-long-owner-password' };
