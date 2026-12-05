/**
 * The frame around every signed-in page. Desktop (900 px and wider): a sidebar and a top bar with
 * the page title, the bell and one primary action. Phone: a top bar and a tab bar at the bottom.
 */
import { createContext, Fragment, type ComponentChildren } from 'preact';
import { useCallback, useContext, useEffect, useRef, useState } from 'preact/hooks';
import type { Role } from '../../src/api/contract.js';
import { Avatar, Badge, Banner, Button, ConfirmDialog, Icon, KeyHint, List, ListRow, Modal, NotificationBell, useFocusTrap, useToast, type IconName } from '../components/index.js';
import { api } from '../lib/api.js';
import { useHotkeys, useInboxCountAnnouncements, usePoll } from '../lib/hooks.js';
import { Link, navigate } from '../lib/router.js';
import { roleAtLeast, useSession } from '../lib/session.js';
import type { NavKey, RouteDef } from './routes.js';

// ---------------------------------------------------------------------------
// The top bar's action slot: a page puts its one main button there with usePageAction().
// ---------------------------------------------------------------------------

const ActionContext = createContext<(node: ComponentChildren) => void>(() => undefined);

/** Shows `node` in the top bar while the page is open (for example "Draft now"). */
export function usePageAction(node: ComponentChildren, deps: readonly unknown[]): void {
  const set = useContext(ActionContext);
  useEffect(() => {
    set(node);
    return () => set(null);
  }, deps);
}

interface NavDef {
  key: NavKey;
  href: string;
  label: string;
  icon: IconName;
}

const MAIN_NAV: readonly NavDef[] = [
  { key: 'home', href: '/', label: 'Home', icon: 'home' },
  { key: 'inbox', href: '/inbox', label: 'Inbox', icon: 'inbox' },
  { key: 'emails', href: '/emails', label: 'Emails', icon: 'mail' },
  { key: 'contacts', href: '/contacts', label: 'Contacts', icon: 'users' },
  { key: 'features', href: '/features', label: 'Features', icon: 'sparkles' },
  { key: 'settings', href: '/settings', label: 'Settings', icon: 'settings' },
];

const MORE_NAV: readonly NavDef[] = [
  { key: 'features', href: '/features', label: 'Features', icon: 'sparkles' },
  { key: 'settings', href: '/settings', label: 'Settings', icon: 'settings' },
  { key: 'connect', href: '/connect', label: 'Connect to Claude', icon: 'plug' },
  { key: 'updates', href: '/updates', label: 'Updates', icon: 'bell' },
  { key: 'account', href: '/account', label: 'Account', icon: 'user' },
];

const ROLE_TEXT: Record<Role, string> = { owner: 'Owner', approver: 'Approver', viewer: 'Viewer' };

export function FocusLayout(props: { children: ComponentChildren; wide?: boolean }) {
  const { info } = useSession();
  return (
    <div class="focus-page">
      <main id="main" class={`focus-card ${props.wide ? 'focus-card-wide' : ''}`}>
        {info && (
          <div class="focus-brand">
            <BrandMark />
          </div>
        )}
        {props.children}
      </main>
    </div>
  );
}

function BrandMark() {
  const { info } = useSession();
  const name = info?.brand.companyName ?? 'Outreach';
  return (
    <span class="brand-mark" aria-hidden="true">
      {info?.brand.logoUrl ? <img src={info.brand.logoUrl} alt="" /> : (name.trim()[0] ?? 'O').toUpperCase()}
    </span>
  );
}

function useInboxCount(enabled: boolean): number {
  const [count, setCount] = useState(0);
  const load = useCallback(async () => {
    try {
      const page = await api('GET /api/inbox', { query: { filter: 'needs_reply', limit: 1 } });
      setCount(page.counts.needs_reply);
    } catch {
      setCount(0);
    }
  }, []);
  useEffect(() => {
    if (enabled) void load();
  }, [enabled, load]);
  usePoll(load, 120_000, enabled);
  useInboxCountAnnouncements(setCount);
  return count;
}

export function Shell(props: { route: RouteDef | null; children: ComponentChildren }) {
  const { info } = useSession();
  const [action, setAction] = useState<ComponentChildren>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const inboxCount = useInboxCount(Boolean(info?.user));
  const active = props.route?.nav;

  useHotkeys({
    'g h': () => navigate('/'),
    'g i': () => navigate('/inbox'),
    'g e': () => navigate('/emails'),
    'g c': () => navigate('/contacts'),
    'g f': () => navigate('/features'),
    'g s': () => navigate('/settings'),
    '/': () => document.querySelector<HTMLInputElement>('[data-search="true"], input[type="search"]')?.focus(),
    '?': () => setShortcutsOpen(true),
  });

  // Moves focus to the page heading after navigation (not on first load), so screen readers
  // hear the new page instead of staying on the link that was pressed.
  const mainRef = useRef<HTMLElement>(null);
  const firstPage = useRef(true);
  const pathKey = `${props.route?.pattern ?? ''}`;
  useEffect(() => {
    if (firstPage.current) {
      firstPage.current = false;
      return;
    }
    const heading = mainRef.current?.querySelector<HTMLElement>('h1');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [pathKey]);

  if (!info?.user) return null;
  return (
    <ActionContext.Provider value={setAction}>
      <div class="app">
        <a class="skip-link" href="#main">
          Skip to content
        </a>
        <aside class="sidebar" aria-label="Main">
          <Link href="/" class="brand">
            <BrandMark />
            <span class="truncate">
              <span class="brand-name truncate" style={{ display: 'block' }}>
                {info.brand.companyName}
              </span>
              <span class="brand-sub">Outreach</span>
            </span>
          </Link>
          <nav class="nav" aria-label="Pages">
            {MAIN_NAV.map((item) => (
              <Link key={item.key} href={item.href} class="nav-item" aria-current={active === item.key ? 'page' : undefined}>
                <Icon name={item.icon} />
                <span>{item.label}</span>
                {item.key === 'inbox' && inboxCount > 0 && <Badge tone="brand" label={`${inboxCount} need a reply`}>{inboxCount}</Badge>}
              </Link>
            ))}
          </nav>
          <nav class="nav nav-section" aria-label="Claude">
            <Link href="/connect" class="nav-item" aria-current={active === 'connect' ? 'page' : undefined}>
              <Icon name="plug" />
              <span>Connect to Claude</span>
            </Link>
          </nav>
          <div class="sidebar-foot">
            <AccountMenu onShortcuts={() => setShortcutsOpen(true)} />
          </div>
        </aside>

        <div class="main">
          <header class="topbar">
            <span class="mobile-only">
              <Link href="/" aria-label="Home" class="brand" >
                <BrandMark />
              </Link>
            </span>
            <div class="topbar-title" aria-hidden="true">
              {props.route?.title ?? 'Not found'}
            </div>
            <div class="topbar-actions">
              {action && <span class="desktop-only">{action}</span>}
              <NotificationBell />
            </div>
          </header>
          <ShellBanners />
          <main id="main" ref={mainRef} class={`content ${props.route?.wide ? 'content-wide' : ''}`} aria-labelledby="page-title">
            {props.children}
          </main>
        </div>

        <nav class="tabbar" aria-label="Pages">
          {MAIN_NAV.slice(0, 4).map((item) => (
            <Link key={item.key} href={item.href} class="tab-item" aria-current={active === item.key ? 'page' : undefined}>
              <Icon name={item.icon} />
              <span>{item.label}</span>
              {item.key === 'inbox' && inboxCount > 0 && <Badge tone="brand" label={`${inboxCount} need a reply`}>{inboxCount}</Badge>}
            </Link>
          ))}
          <button type="button" class="tab-item" aria-haspopup="dialog" aria-expanded={moreOpen} aria-current={active && ['features', 'settings', 'connect', 'account', 'updates'].includes(active) ? 'page' : undefined} onClick={() => setMoreOpen(true)}>
            <Icon name="menu" />
            <span>More</span>
          </button>
        </nav>

        {moreOpen && (
          <Modal title="More" onClose={() => setMoreOpen(false)}>
            <List label="More pages">
              {MORE_NAV.map((item) => (
                <ListRow key={item.key} href={item.href} leading={<Icon name={item.icon} />} title={item.label} trailing={<Icon name="chevron-right" size="sm" />} selected={active === item.key} />
              ))}
            </List>
            <SignOutButton block />
          </Modal>
        )}
        {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      </div>
    </ActionContext.Provider>
  );
}

function SignOutButton(props: { block?: boolean }) {
  const { setSession } = useSession();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    setBusy(true);
    try {
      setSession(await api('POST /api/auth/logout'));
      navigate('/login', { replace: true });
    } catch {
      toast.problem('Could not sign out. Please try again.');
      setBusy(false);
    }
  };
  return (
    <Button variant="secondary" icon="log-out" block={props.block} loading={busy} onClick={() => void signOut()}>
      Sign out
    </Button>
  );
}

function AccountMenu(props: { onShortcuts: () => void }) {
  const { info, setSession } = useSession();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const user = info?.user;
  if (!user) return null;
  const close = () => setOpen(false);
  const signOut = async () => {
    close();
    try {
      setSession(await api('POST /api/auth/logout'));
    } finally {
      navigate('/login', { replace: true });
    }
  };
  return (
    <>
      <button type="button" class="account-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Avatar name={user.name} />
        <span class="grow truncate">
          <span class="account-name truncate" style={{ display: 'block' }}>
            {user.name}
          </span>
          <span class="account-role">{ROLE_TEXT[user.role]}</span>
        </span>
        <Icon name="chevron-down" size="sm" />
      </button>
      {open && <AccountMenuPopover menuRef={menuRef} onClose={close} onShortcuts={props.onShortcuts} onSignOut={() => void signOut()} />}
    </>
  );
}

function AccountMenuPopover(props: { menuRef: { current: HTMLDivElement | null }; onClose: () => void; onShortcuts: () => void; onSignOut: () => void }) {
  useFocusTrap(props.menuRef, props.onClose);
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (props.menuRef.current && target && !props.menuRef.current.contains(target) && !(target instanceof Element && target.closest('.account-btn'))) props.onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [props]);
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...(props.menuRef.current?.querySelectorAll<HTMLElement>('.menu-item') ?? [])];
    const index = items.indexOf(document.activeElement as HTMLElement);
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div ref={props.menuRef} class="popover menu" role="menu" aria-label="Account" style={{ bottom: 'calc(100% + 6px)', left: 0, right: 0 }} onKeyDown={onKey}>
      <Link href="/account" class="menu-item" onClick={props.onClose}>
        <Icon name="user" />
        Account and theme
      </Link>
      <Link href="/connect" class="menu-item" onClick={props.onClose}>
        <Icon name="plug" />
        Connect to Claude
      </Link>
      <button
        type="button"
        class="menu-item"
        role="menuitem"
        onClick={() => {
          props.onClose();
          props.onShortcuts();
        }}
      >
        <Icon name="keyboard" />
        Keyboard shortcuts
      </button>
      <div class="menu-sep" role="separator" />
      <button type="button" class="menu-item" role="menuitem" onClick={props.onSignOut}>
        <Icon name="log-out" />
        Sign out
      </button>
    </div>
  );
}

function ShellBanners() {
  const { info, refresh, setSession } = useSession();
  const toast = useToast();
  const [confirm, setConfirm] = useState<'demo' | 'resume' | null>(null);
  if (!info?.user) return null;
  const owner = roleAtLeast(info.user.role, 'owner');
  return (
    <div class="banners">
      {info.demo && (
        <Banner tone="info" icon="sparkles" actions={owner ? <Button size="sm" variant="quiet" class="banner-demo-remove" aria-label="Remove demo data" onClick={() => setConfirm('demo')}>Remove</Button> : undefined}>
          <strong>Demo data.</strong> Nothing is really sent.
        </Banner>
      )}
      {info.sendingStopped && (
        <Banner tone="problem" icon="stop" actions={owner ? <Button size="sm" variant="secondary" onClick={() => setConfirm('resume')}>Switch sending back on</Button> : undefined}>
          <strong>All sending is stopped.</strong> No emails or replies go out until an owner switches it back on.
        </Banner>
      )}
      {!info.setup.complete && !info.demo && owner && (
        <Banner tone="attention" icon="flag" actions={<Button size="sm" variant="secondary" href={info.setup.nextStep ? `/setup/${info.setup.nextStep}` : '/setup'}>Continue setting up</Button>}>
          A few setup steps are left before weekly emails can go out.
        </Banner>
      )}
      {confirm === 'demo' && (
        <ConfirmDialog
          title="Remove demo data?"
          message="This deletes the demo company, contacts, emails and replies. Anything you added yourself stays."
          confirmLabel="Remove demo data"
          tone="danger"
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            const result = await api('POST /api/demo/remove');
            toast.good(`Demo data removed (${result.removed} items).`);
            await refresh();
            navigate(result.setup.nextStep ? `/setup/${result.setup.nextStep}` : '/setup');
          }}
        />
      )}
      {confirm === 'resume' && (
        <ConfirmDialog
          title="Switch sending back on?"
          message="Weekly emails and replies can go out again. Waves that were paused stay paused until someone resumes them."
          confirmLabel="Switch sending back on"
          note={{ label: 'Why is it safe to send again?', required: true, placeholder: 'For example: the bounce problem is fixed' }}
          onClose={() => setConfirm(null)}
          onConfirm={async (note) => {
            await api('POST /api/sending/resume', { body: { note } });
            toast.good('Sending is switched back on.');
            const session = await api('GET /api/session');
            setSession(session);
          }}
        />
      )}
    </div>
  );
}

const SHORTCUTS: ReadonlyArray<{ keys: string[]; text: string }> = [
  { keys: ['g', 'h'], text: 'Go to Home' },
  { keys: ['g', 'i'], text: 'Go to Inbox' },
  { keys: ['g', 'e'], text: 'Go to Emails' },
  { keys: ['g', 'c'], text: 'Go to Contacts' },
  { keys: ['g', 'f'], text: 'Go to Features' },
  { keys: ['g', 's'], text: 'Go to Settings' },
  { keys: ['/'], text: 'Search on this page' },
  { keys: ['j', 'k'], text: 'Next and previous in a list' },
  { keys: ['r'], text: 'Reply (Inbox)' },
  { keys: ['e'], text: 'Mark done (Inbox)' },
  { keys: ['?'], text: 'Show this list' },
];

function ShortcutsDialog(props: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" description="Press the keys one after the other." onClose={props.onClose}>
      <dl class="shortcut-list">
        {SHORTCUTS.map((s) => (
          <Fragment key={s.text}>
            <dt class="shortcut-keys">
              <KeyHint keys={s.keys} />
            </dt>
            <dd style={{ margin: 0 }}>{s.text}</dd>
          </Fragment>
        ))}
      </dl>
    </Modal>
  );
}
