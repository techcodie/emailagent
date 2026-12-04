/**
 * The running app: one store and the effective config, rebuilt when settings change in the app.
 * Everything that used to take `{ store, cfg, transport, llm }` reads them from here through
 * getters, so a saved setting takes effect at once without a restart.
 */
import type { Config } from './config.js';
import { Store } from './db/store.js';
import { createLlmClient, type LlmClient } from './llm/client.js';
import { createTransport } from './send/transport.js';
import { effectiveConfig, envLockedKeys } from './settings/effective.js';
import { databasePathOf, dataDirOf, ensureDataDir, isSetupComplete, loadTokenSecret } from './settings/first-run.js';
import type { Transport } from './types.js';
import { log } from './util/log.js';

export interface Runtime {
  readonly store: Store;
  readonly dataDir: string;
  /** The current effective config. */
  readonly cfg: Config;
  /** Rebuilt when the mail settings change. */
  readonly transport: Transport;
  /** null when the AI is off (offline writer). */
  readonly llm: LlmClient | null;
  readonly setupComplete: boolean;
  /** Demo data is loaded (meta demo_mode = '1'). */
  readonly demo: boolean;
  /** The database lives in memory (tests): nothing is written to the data folder. */
  readonly inMemory: boolean;
  /** The server's environment: non-empty values win over saved settings. */
  readonly env: NodeJS.ProcessEnv;
  now(): Date;
  /** Re-reads settings, rebuilds cfg, transport and llm, then tells the listeners. */
  reload(): void;
  onChange(listener: () => void): () => void;
  /** Setting keys the environment sets, shown read-only as "Set on the server". */
  lockedKeys(): string[];
}

export interface RuntimeOptions {
  env?: NodeJS.ProcessEnv;
  store?: Store;
  /** A fixed config (tests, version 1 callers): used as it is and never reloaded from the database. */
  cfg?: Config;
  transport?: Transport;
  llm?: LlmClient | null;
  now?: () => Date;
}

export function createRuntime(opts: RuntimeOptions = {}): Runtime {
  const env = opts.env ?? process.env;
  const fixedCfg = opts.cfg ?? null;
  const dbPath = fixedCfg ? fixedCfg.databasePath : databasePathOf(env);
  const inMemory = dbPath === ':memory:';
  const dataDir = fixedCfg ? fixedCfg.app.dataDir : dataDirOf(env);
  if (!inMemory && !fixedCfg) ensureDataDir(dataDir);
  const store = opts.store ?? Store.open(dbPath);
  const tokenSecret = fixedCfg ? fixedCfg.tokenSecret : loadTokenSecret(env, dataDir, inMemory);

  const build = (): Config => fixedCfg ?? effectiveConfig({ env, store, tokenSecret, dataDir });
  let cfg = build();
  let transport = opts.transport ?? createTransport(cfg);
  let llm = opts.llm !== undefined ? opts.llm : createLlmClient(cfg);
  const listeners = new Set<() => void>();

  const rebuild = (): void => {
    if (fixedCfg) return;
    const next = build();
    if (!opts.transport && mailChanged(cfg, next)) {
      const old = transport;
      transport = createTransport(next);
      // Pooled SMTP connections of the old account are closed once they finish.
      void old.close?.().catch(() => undefined);
    }
    if (opts.llm === undefined && (next.llm.provider !== cfg.llm.provider || next.llm.apiKey !== cfg.llm.apiKey)) {
      llm = createLlmClient(next);
    }
    cfg = next;
  };

  return {
    store,
    dataDir,
    inMemory,
    env,
    get cfg() {
      return cfg;
    },
    get transport() {
      return transport;
    },
    get llm() {
      return llm;
    },
    get setupComplete() {
      return isSetupComplete(store, env);
    },
    get demo() {
      return store.getMeta('demo_mode') === '1';
    },
    now: opts.now ?? (() => new Date()),
    reload() {
      rebuild();
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch (err) {
          log.error('settings listener failed', { error: err instanceof Error ? err.message : 'unknown' });
        }
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    lockedKeys() {
      return envLockedKeys(env);
    },
  };
}

function mailChanged(a: Config, b: Config): boolean {
  return a.mail.transport !== b.mail.transport || a.mail.smtpUrl !== b.mail.smtpUrl || a.mail.outboxDir !== b.mail.outboxDir || a.mail.requireTls !== b.mail.requireTls;
}
