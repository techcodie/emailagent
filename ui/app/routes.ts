/**
 * Every page of the app, keyed by the contract's `UiRoute` patterns. Fixed paths come before
 * patterns with parameters ("/contacts/import" before "/contacts/:id") because the first match wins.
 */
import type { ComponentType } from 'preact';
import type { UiRoute } from '../../src/api/contract.js';
import Account from '../pages/Account.js';
import Connect from '../pages/Connect.js';
import ConnectAllow from '../pages/ConnectAllow.js';
import ConnectGuide from '../pages/ConnectGuide.js';
import ContactDetail from '../pages/ContactDetail.js';
import ContactImport from '../pages/ContactImport.js';
import Contacts from '../pages/Contacts.js';
import EmailDetail from '../pages/EmailDetail.js';
import Emails from '../pages/Emails.js';
import FeatureDiscover from '../pages/FeatureDiscover.js';
import Features from '../pages/Features.js';
import Home from '../pages/Home.js';
import Inbox from '../pages/Inbox.js';
import Login from '../pages/Login.js';
import Settings from '../pages/Settings.js';
import Setup from '../pages/Setup.js';
import Updates from '../pages/Updates.js';
import Welcome from '../pages/Welcome.js';

export type PageComponent = ComponentType<{ params: Record<string, string> }>;

/** shell: sidebar and tabs. focus: one centred column without navigation (sign-in, setup, consent). */
export type Layout = 'shell' | 'focus';

export type NavKey = 'home' | 'inbox' | 'emails' | 'contacts' | 'features' | 'settings' | 'connect' | 'account' | 'updates';

export interface RouteDef {
  pattern: UiRoute;
  page: PageComponent;
  title: string;
  layout: Layout;
  /** Open without signing in. */
  public?: boolean;
  nav?: NavKey;
  /** Full-width content (two-pane pages such as the inbox). */
  wide?: boolean;
}

export const ROUTES: readonly RouteDef[] = [
  { pattern: '/', page: Home, title: 'Home', layout: 'shell', nav: 'home' },
  { pattern: '/login', page: Login, title: 'Sign in', layout: 'focus', public: true },
  { pattern: '/welcome/:token', page: Welcome, title: 'Welcome', layout: 'focus', public: true },
  { pattern: '/setup', page: Setup, title: 'Set up', layout: 'focus' },
  { pattern: '/setup/:step', page: Setup, title: 'Set up', layout: 'focus' },
  { pattern: '/inbox', page: Inbox, title: 'Inbox', layout: 'shell', nav: 'inbox', wide: true },
  { pattern: '/inbox/:threadId', page: Inbox, title: 'Inbox', layout: 'shell', nav: 'inbox', wide: true },
  { pattern: '/emails', page: Emails, title: 'Emails', layout: 'shell', nav: 'emails' },
  { pattern: '/emails/:id', page: EmailDetail, title: 'Email', layout: 'shell', nav: 'emails' },
  { pattern: '/contacts', page: Contacts, title: 'Contacts', layout: 'shell', nav: 'contacts' },
  { pattern: '/contacts/import', page: ContactImport, title: 'Import contacts', layout: 'shell', nav: 'contacts' },
  { pattern: '/contacts/:id', page: ContactDetail, title: 'Contact', layout: 'shell', nav: 'contacts' },
  { pattern: '/features', page: Features, title: 'Features', layout: 'shell', nav: 'features' },
  { pattern: '/features/discover', page: FeatureDiscover, title: 'Find features', layout: 'shell', nav: 'features' },
  { pattern: '/updates', page: Updates, title: 'Updates', layout: 'shell', nav: 'updates' },
  { pattern: '/settings', page: Settings, title: 'Settings', layout: 'shell', nav: 'settings' },
  { pattern: '/settings/:section', page: Settings, title: 'Settings', layout: 'shell', nav: 'settings' },
  { pattern: '/connect', page: Connect, title: 'Connect to Claude', layout: 'shell', nav: 'connect' },
  { pattern: '/connect/allow', page: ConnectAllow, title: 'Allow Claude', layout: 'focus' },
  { pattern: '/connect/guide', page: ConnectGuide, title: 'Connect Claude: the guide', layout: 'focus', public: true },
  { pattern: '/account', page: Account, title: 'Account', layout: 'shell', nav: 'account' },
];

export const ROUTE_PATTERNS: readonly UiRoute[] = ROUTES.map((r) => r.pattern);

export function routeFor(pattern: UiRoute): RouteDef {
  return ROUTES.find((r) => r.pattern === pattern) as RouteDef;
}
