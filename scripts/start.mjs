#!/usr/bin/env node
/**
 * `npm start`: builds what is missing, then runs the server. No file editing is needed first:
 * settings are made in the app, and a missing token secret is created in the data folder.
 * - The server is built with tsc when dist/cli.js is missing or older than package.json.
 * - The app is built with ui/build.mjs when dist/ui/index.html is missing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const node = process.execPath;

function run(args, what) {
  process.stderr.write(`${what}...\n`);
  const result = spawnSync(node, args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) {
    process.stderr.write(`${what} failed. Run "npm install" first, then try "npm start" again.\n`);
    process.exit(result.status ?? 1);
  }
}

const cli = join(root, 'dist', 'cli.js');
const stale = !existsSync(cli) || statSync(cli).mtimeMs < statSync(join(root, 'package.json')).mtimeMs;
if (stale) run([join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], 'Building the server');
if (!existsSync(join(root, 'dist', 'ui', 'index.html')) && existsSync(join(root, 'ui', 'build.mjs'))) {
  run([join(root, 'ui', 'build.mjs')], 'Building the app');
}

// Ctrl+C and `docker stop` reach the server, which closes the database cleanly.
const server = spawn(node, [cli, 'serve', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', (code, signal) => process.exit(code ?? (signal ? 0 : 1)));
