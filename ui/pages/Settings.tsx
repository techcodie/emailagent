/**
 * Settings: a list of sections on the left (a list of its own on phones) and the chosen section.
 * The page loads the settings once and shares them with every section.
 */
import type { ComponentType } from 'preact';
import type { SettingsSection } from '../../src/api/contract.js';
import { Banner, Button, Icon, PageHeader, Skeleton, type IconName } from '../components/index.js';
import { useApi } from '../lib/hooks.js';
import { Link } from '../lib/router.js';
import { useCan } from '../lib/session.js';
import Claude from './settings/Claude.js';
import Company from './settings/Company.js';
import ConnectedApps from './settings/ConnectedApps.js';
import { SettingsContext } from './settings/context.js';
import EmailAccount from './settings/EmailAccount.js';
import Limits from './settings/Limits.js';
import Notifications from './settings/Notifications.js';
import Schedule from './settings/Schedule.js';
import Sending from './settings/Sending.js';
import Team from './settings/Team.js';
import './settings/settings.css';

interface SectionDef {
  id: SettingsSection;
  label: string;
  icon: IconName;
  Component: ComponentType;
  danger?: boolean;
}

const SECTIONS: readonly SectionDef[] = [
  { id: 'company', label: 'Company', icon: 'globe', Component: Company },
  { id: 'email', label: 'Email account', icon: 'mail', Component: EmailAccount },
  { id: 'claude', label: 'Claude', icon: 'claude', Component: Claude },
  { id: 'schedule', label: 'Schedule', icon: 'calendar', Component: Schedule },
  { id: 'team', label: 'Team', icon: 'users', Component: Team },
  { id: 'limits', label: 'Limits', icon: 'shield', Component: Limits },
  { id: 'notifications', label: 'Notifications', icon: 'bell', Component: Notifications },
  { id: 'connected-apps', label: 'Connected apps', icon: 'plug', Component: ConnectedApps },
  { id: 'sending', label: 'Stop all sending', icon: 'stop', Component: Sending, danger: true },
];

export default function Page(props: { params: Record<string, string> }) {
  const settings = useApi('GET /api/settings');
  const isOwner = useCan('owner');
  const requested = SECTIONS.find((s) => s.id === props.params.section) ?? null;
  // On a wide screen the first section shows straight away; on a phone the list comes first.
  const current = requested ?? (typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches ? SECTIONS[0] : null);
  const state = {
    view: settings.data,
    error: settings.error?.message ?? null,
    reload: settings.reload,
    setView: settings.setData,
  };
  return (
    <>
      <PageHeader
        title={requested ? requested.label : 'Settings'}
        back={requested ? { href: '/settings', label: 'Settings' } : undefined}
        description={requested ? undefined : isOwner ? 'Your company, email account, Claude, schedule, team and limits.' : 'Only the owner can change most settings. You can look.'}
      />
      <div class={`settings-layout ${requested ? 'has-section' : ''}`}>
        <nav class="settings-nav" aria-label="Settings sections">
          {SECTIONS.filter((s) => !s.danger).map((s) => (
            <SectionLink key={s.id} section={s} current={current?.id === s.id} />
          ))}
          <Link href="/connect">
            <Icon name="claude" size="sm" />
            Connect to Claude
          </Link>
          {/* Stop all sending stays last, apart from the everyday settings. */}
          {SECTIONS.filter((s) => s.danger).map((s) => (
            <SectionLink key={s.id} section={s} current={current?.id === s.id} />
          ))}
        </nav>
        <div class="stack-lg">
          {settings.error && !settings.data ? (
            <Banner tone="problem" inline actions={<Button size="sm" onClick={() => void settings.reload()}>Try again</Button>}>
              {settings.error.message}
            </Banner>
          ) : !settings.data ? (
            <Skeleton lines={6} label="Loading settings" />
          ) : current ? (
            <SettingsContext.Provider value={state}>
              <current.Component key={current.id} />
            </SettingsContext.Provider>
          ) : null}
        </div>
      </div>
    </>
  );
}

function SectionLink(props: { section: SectionDef; current: boolean }) {
  const s = props.section;
  return (
    <Link href={`/settings/${s.id}`} class={s.danger ? 'danger' : undefined} aria-current={props.current ? 'page' : undefined}>
      <Icon name={s.icon} size="sm" />
      {s.label}
    </Link>
  );
}
