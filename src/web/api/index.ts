/**
 * Every JSON API plugin, in registration order. One file per area under src/web/api/; each
 * registers its routes through `ctx.route`, so access rules are declared next to each route.
 */
import { authPlugin } from './auth.js';
import { connectPlugin } from './connect.js';
import { contactsPlugin } from './contacts.js';
import type { ApiPlugin } from './context.js';
import { emailsPlugin } from './emails.js';
import { featuresPlugin } from './features.js';
import { inboxPlugin } from './inbox.js';
import { oauthPlugin } from './oauth.js';
import { overviewPlugin } from './overview.js';
import { pushPlugin } from './push.js';
import { settingsPlugin } from './settings.js';
import { setupPlugin } from './setup.js';
import { updatesPlugin } from './updates.js';

export const API_PLUGINS: ReadonlyArray<{ name: string; plugin: ApiPlugin }> = [
  { name: 'auth', plugin: authPlugin },
  { name: 'updates', plugin: updatesPlugin },
  { name: 'setup', plugin: setupPlugin },
  { name: 'settings', plugin: settingsPlugin },
  { name: 'contacts', plugin: contactsPlugin },
  { name: 'features', plugin: featuresPlugin },
  { name: 'inbox', plugin: inboxPlugin },
  { name: 'connect', plugin: connectPlugin },
  { name: 'oauth', plugin: oauthPlugin },
  { name: 'overview', plugin: overviewPlugin },
  { name: 'emails', plugin: emailsPlugin },
  { name: 'push', plugin: pushPlugin },
];
