/**
 * Connect to Claude in the app: the address to paste into Claude, whether Claude has connected,
 * the connected apps (the owner can remove one), and the consent page's Allow / Don't allow.
 */
import { z } from 'zod';
import type { ConnectView } from '../../api/contract.js';
import { ConsentError, consentView, decideConsent } from '../../oauth/authorize.js';
import { baseHasPath, isPublicHttps, mcpResource } from '../../oauth/metadata.js';
import { getGrant, lastConnection, listActiveGrants, revokeGrant } from '../../oauth/repo.js';
import type { Runtime } from '../../runtime.js';
import { ApiHttpError, idParam, parseBody, requireUser, type ApiPlugin } from './context.js';

export const EXAMPLE_REQUESTS: readonly string[] = [
  "What happened with this week's email?",
  'Show me replies that need an answer',
  "Draft a reply to Meera saying we'll call on Friday",
  'Pause sending',
  'Add a contact who signed up at the trade fair',
];

export function buildConnectView(rt: Runtime): ConnectView {
  const mcpUrl = mcpResource(rt.cfg);
  const last = lastConnection(rt.store);
  return {
    mcpUrl,
    reachable: isPublicHttps(rt.cfg) && !baseHasPath(rt.cfg) ? 'public_https' : 'local_only',
    claudeCodeCommand: `claude mcp add --transport http outreach ${mcpUrl}`,
    lastConnectedAt: last?.at ?? null,
    lastClientName: last?.clientName ?? null,
    apps: listActiveGrants(rt.store).map((r) => ({
      id: r.grant.id,
      clientName: r.clientName,
      clientUri: r.clientUri,
      userName: r.userName,
      createdAt: r.grant.createdAt,
      lastUsedAt: r.grant.lastUsedAt,
    })),
    examples: [...EXAMPLE_REQUESTS],
  };
}

const decisionSchema = z.object({ allow: z.boolean() });

function requestId(params: Record<string, string>): string {
  const id = params.id ?? '';
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(id)) throw new ApiHttpError(404, 'not_found', 'This connection request has expired. Go back to Claude and press Connect again.');
  return id;
}

function consentProblem(err: unknown): never {
  if (err instanceof ConsentError) throw new ApiHttpError(410, 'gone', err.message);
  throw err;
}

export const connectPlugin: ApiPlugin = (_app, ctx) => {
  const rt = ctx.runtime;

  ctx.route('GET /api/connect', 'viewer', () => buildConnectView(rt));

  ctx.route('DELETE /api/connect/apps/:id', 'owner', (req) => {
    const user = requireUser(req);
    const id = idParam(req.params);
    const grant = getGrant(rt.store, id);
    if (!grant || grant.revokedAt) throw new ApiHttpError(404, 'not_found', 'That app is not connected any more.');
    if (revokeGrant(rt.store, id, rt.now())) rt.store.audit(ctx.actor(user), 'oauth.revoke', null, { grantId: id });
    return buildConnectView(rt);
  });

  ctx.route('GET /api/oauth/requests/:id', 'viewer', (req) => {
    const user = requireUser(req);
    try {
      return consentView(rt.store, requestId(req.params), user, rt.now());
    } catch (err) {
      return consentProblem(err);
    }
  });

  ctx.route(
    'POST /api/oauth/requests/:id/decision',
    'viewer',
    (req) => {
      const user = requireUser(req);
      const { allow } = parseBody(decisionSchema, req.body);
      try {
        const result = decideConsent(rt.store, rt.cfg, requestId(req.params), user, allow, rt.now());
        if (result.grantId !== null) rt.store.audit(ctx.actor(user), 'oauth.grant', null, { grantId: result.grantId, clientName: result.clientName });
        return { redirectTo: result.redirectTo };
      } catch (err) {
        return consentProblem(err);
      }
    },
    { rateLimitPerMinute: 20 },
  );
};
