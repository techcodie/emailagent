/**
 * OAuth 2.1 and the remote MCP endpoint; registers /.well-known/*, /oauth/* and /mcp on the root app.
 * owner: claude-connect. A stub until that part is built, so the server starts and its routes answer 404.
 */
import type { ApiPlugin } from './context.js';

export const oauthPlugin: ApiPlugin = async () => {};
