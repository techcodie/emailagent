/**
 * Decides what to show for the current address: the setup wizard while there is no owner,
 * the sign-in page for people who are signed out, otherwise the page inside the shell.
 */
import { useEffect, useRef } from 'preact/hooks';
import type { SessionInfo } from '../../src/api/contract.js';
import { Button, EmptyState, Spinner } from '../components/index.js';
import { useDocumentTitle } from '../lib/hooks.js';
import { matchRoute, navigate, safeNextPath, useLocation } from '../lib/router.js';
import { useSession } from '../lib/session.js';
import NotFound from './NotFound.js';
import { ROUTE_PATTERNS, routeFor, type RouteDef } from './routes.js';
import { FocusLayout, Shell } from './Shell.js';

/** Where to send someone, or null to show the page they asked for. Pure, so the rules are easy to read. */
export function redirectFor(session: SessionInfo, route: RouteDef | null, path: string, search: string): string | null {
  const here = path + search;
  if (session.setup.needsOwner) return path.startsWith('/setup') ? null : '/setup';
  if (!session.user) {
    if (route?.public) return null;
    return `/login?next=${encodeURIComponent(here)}`;
  }
  if (route?.pattern === '/login') return safeNextPath(new URLSearchParams(search).get('next'));
  return null;
}

export function AppRouter() {
  const { info, error, refresh } = useSession();
  const { path, search } = useLocation();
  const match = matchRoute(ROUTE_PATTERNS, path);
  const route = match ? routeFor(match.pattern) : null;
  const sentToSetup = useRef(false);
  useDocumentTitle(route?.title ?? 'Not found', info?.brand.companyName);

  const target = info ? redirectFor(info, route, path, search) : null;
  useEffect(() => {
    if (target) navigate(target, { replace: true });
  }, [target]);

  // An owner who has not finished setting up starts in the wizard once per visit; after that the
  // banner links back to it, so they can still look around.
  useEffect(() => {
    if (!info?.user || info.setup.complete || info.user.role !== 'owner' || sentToSetup.current) return;
    sentToSetup.current = true;
    if (path === '/') navigate(info.setup.nextStep ? `/setup/${info.setup.nextStep}` : '/setup', { replace: true });
  }, [info, path]);

  if (!info) {
    return (
      <FocusLayout>
        {error ? (
          <EmptyState icon="alert" title="The app could not be reached" actions={<Button variant="primary" onClick={() => void refresh()}>Try again</Button>}>
            {error} If this keeps happening, check that the app is running.
          </EmptyState>
        ) : (
          <div class="boot">
            <Spinner label="Opening your outreach app…" />
          </div>
        )}
      </FocusLayout>
    );
  }
  if (target) return null;
  if (!route || !match) {
    return info.user ? (
      <Shell route={null}>
        <NotFound />
      </Shell>
    ) : (
      <FocusLayout>
        <NotFound />
      </FocusLayout>
    );
  }
  const Page = route.page;
  const page = <Page key={route.pattern} params={match.params} />;
  return route.layout === 'focus' ? <FocusLayout wide={route.pattern.startsWith('/setup') || route.pattern === '/connect/allow' || route.pattern === '/connect/guide'}>{page}</FocusLayout> : <Shell route={route}>{page}</Shell>;
}
