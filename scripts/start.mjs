#!/usr/bin/env node
/**
 * `npm start`: builds what is missing, then runs the server. No file editing is needed first:
 * settings are made in the app, and a missing token secret is created in the data folder.
 * - The server is built with tsc when dist/cli.js is missing or older than package.json or src/.
 * - The app is built with ui/build.mjs when dist/ui/index.html is missing or older than ui/.
 * So after getting a new version (git pull), npm start never runs the old code.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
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

/** The newest change time of any file under `dir` (0 when it is missing, as in a Docker image). */
function newest(dir) {
  if (!existsSync(dir)) return 0;
  let latest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    latest = Math.max(latest, entry.isDirectory() ? newest(full) : statSync(full).mtimeMs);
  }
  return latest;
}

/** When `file` was built (0 when it is missing). */
function builtAt(file) {
  return existsSync(file) ? statSync(file).mtimeMs : 0;
}

const cli = join(root, 'dist', 'cli.js');
if (builtAt(cli) < Math.max(statSync(join(root, 'package.json')).mtimeMs, newest(join(root, 'src')))) {
  run([join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.build.json'], 'Building the server');
}
if (existsSync(join(root, 'ui', 'build.mjs')) && builtAt(join(root, 'dist', 'ui', 'index.html')) < newest(join(root, 'ui'))) {
  run([join(root, 'ui', 'build.mjs')], 'Building the app');
}

// Ctrl+C and `docker stop` reach the server, which closes the database cleanly.
const server = spawn(node, [cli, 'serve', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.kill(signal));
server.on('exit', (code, signal) => process.exit(code ?? (signal ? 0 : 1)));
