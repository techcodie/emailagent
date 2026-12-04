/** The server files: the image runs as a normal user with a health check and one data volume. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const dockerfile = readFileSync('Dockerfile', 'utf8');

interface Compose {
  services: Record<string, { build?: string; image?: string; ports?: string[]; expose?: string[]; volumes?: string[]; environment?: Record<string, string> }>;
  volumes: Record<string, unknown>;
}

describe('Dockerfile', () => {
  it('builds in stages on Node 22 and runs as the node user', () => {
    expect(dockerfile).toMatch(/^FROM node:22-bookworm-slim AS build$/m);
    expect(dockerfile).toMatch(/^FROM node:22-bookworm-slim AS runtime$/m);
    expect(dockerfile).toMatch(/RUN npm ci --omit=dev/);
    expect(dockerfile).toMatch(/RUN npm run build/);
    const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'));
    expect(runtime).toMatch(/^USER node$/m);
    expect(runtime).not.toMatch(/g\+\+/);
  });

  it('keeps data in /data, listens on all addresses and checks its health', () => {
    expect(dockerfile).toMatch(/^VOLUME \/data$/m);
    expect(dockerfile).toMatch(/DATABASE_PATH=\/data\/outreach\.db/);
    expect(dockerfile).toMatch(/HOST=0\.0\.0\.0/);
    expect(dockerfile).toMatch(/TRUST_PROXY=true/);
    expect(dockerfile).toMatch(/HEALTHCHECK [^\n]*\\\n\s+CMD \["node", "-e", "fetch\('http:\/\/127\.0\.0\.1:8787\/health'\)/);
    expect(dockerfile).toMatch(/^CMD \["node", "dist\/cli\.js", "serve"\]$/m);
  });
});

describe('docker-compose.yml', () => {
  const compose = parse(readFileSync('docker-compose.yml', 'utf8')) as Compose;

  it('puts the app behind Caddy with no published app port', () => {
    const app = compose.services.app;
    expect(app?.ports).toBeUndefined();
    expect(app?.volumes).toEqual(['data:/data']);
    expect(app?.environment?.PUBLIC_BASE_URL).toMatch(/^https:\/\/\$\{DOMAIN:\?/);
    const caddy = compose.services.caddy;
    expect(caddy?.image).toBe('caddy:2');
    expect(caddy?.ports).toEqual(expect.arrayContaining(['80:80', '443:443']));
    expect(caddy?.volumes).toContain('./deploy/Caddyfile:/etc/caddy/Caddyfile:ro');
    expect(Object.keys(compose.volumes).sort()).toEqual(['caddy_config', 'caddy_data', 'data']);
  });

  it('proxies the domain to the app with compression', () => {
    const caddyfile = readFileSync('deploy/Caddyfile', 'utf8');
    expect(caddyfile).toMatch(/^\{\$DOMAIN\} \{$/m);
    expect(caddyfile).toMatch(/reverse_proxy app:8787/);
    expect(caddyfile).toMatch(/encode zstd gzip/);
  });

  it('keeps secrets and local data out of the image', () => {
    const ignore = readFileSync('.dockerignore', 'utf8').split('\n');
    expect(ignore).toEqual(expect.arrayContaining(['.env', 'data', 'node_modules', '*.db']));
  });
});
