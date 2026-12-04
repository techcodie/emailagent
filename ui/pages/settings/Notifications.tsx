/**
 * Settings section: Notifications. This device's push on or off (with a test), which updates make
 * a push, the optional daily summary email and who gets the reports. The device switch is for
 * everyone; the rest is the owner's to change.
 */
import { useEffect, useState } from 'preact/hooks';
import type { NotificationSettings, PushKind } from '../../../src/api/contract.js';
import { Banner, Button, Card, Checkbox, Skeleton, Switch, TextArea, TextField, useToast } from '../../components/index.js';
import { api, ApiError, errorMessage } from '../../lib/api.js';
import { currentPushSubscription, pushSupported, subscribeToPush, unsubscribeFromPush } from '../../lib/push.js';
import { useApi } from '../../lib/hooks.js';
import { useCan } from '../../lib/session.js';
import './notifications.css';

const KINDS: Array<{ kind: PushKind; label: string; help: string }> = [
  { kind: 'approval_needed', label: 'An email is waiting for your OK', help: 'Only for people who approve emails.' },
  { kind: 'interested_reply', label: 'Someone replied and is interested', help: 'Including people who ask for a call.' },
  { kind: 'sending_paused', label: 'Sending paused or stopped', help: 'For example when too many emails bounce.' },
  { kind: 'weekly_report', label: 'The weekly report is ready', help: 'Once a week.' },
  { kind: 'inbox_failing', label: 'Replies cannot be read', help: 'When the email account stops working.' },
];

const OUTCOME_TEXT: Record<string, string> = {
  blocked: 'Notifications are blocked for this site. Allow them in your browser’s site settings, then try again.',
  unsupported: 'This browser cannot show notifications. On an iPhone, first add the app to your Home Screen, then open it from there.',
  unavailable: 'Notifications need the app on an https address. Ask whoever set up the server.',
};

function DeviceSwitch() {
  const toast = useToast();
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const supported = pushSupported();

  useEffect(() => {
    void currentPushSubscription()
      .then((sub) => setOn(sub !== null))
      .catch(() => setOn(false));
  }, []);

  const change = async (next: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      if (next) {
        const outcome = await subscribeToPush();
        if (outcome === 'on') {
          setOn(true);
          toast.good('Notifications are on for this device.');
        } else setProblem(OUTCOME_TEXT[outcome] ?? 'Notifications could not be switched on.');
      } else {
        await unsubscribeFromPush();
        setOn(false);
        toast.show('Notifications are off for this device.');
      }
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const result = await api('POST /api/push/test');
      if (result.ok) toast.good(result.message);
      else setProblem(result.hint ? `${result.message} ${result.hint}` : result.message);
    } catch (err) {
      setProblem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="stack-sm">
      <Switch
        label="Notifications on this device"
        help={supported ? 'A short alert on this phone or computer when something needs you. Nothing private is in the alert itself.' : OUTCOME_TEXT.unsupported}
        checked={on === true}
        disabled={!supported || busy || on === null}
        onChecked={(next) => void change(next)}
      />
      {on && (
        <div>
          <Button variant="secondary" size="sm" icon="bell" loading={busy} onClick={() => void test()}>
            Send a test
          </Button>
        </div>
      )}
      {problem && (
        <Banner tone="attention" inline>
          {problem}
        </Banner>
      )}
    </div>
  );
}

function splitEmails(text: string): string[] {
  return text
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function Preferences(props: { initial: NotificationSettings; canEdit: boolean }) {
  const toast = useToast();
  const [kinds, setKinds] = useState<PushKind[]>(props.initial.pushKinds);
  const [daily, setDaily] = useState(props.initial.dailySummaryEmail);
  const [time, setTime] = useState(props.initial.dailySummaryTime);
  const [emails, setEmails] = useState(props.initial.reportEmails.join('\n'));
  const [saving, setSaving] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const toggle = (kind: PushKind, checked: boolean) =>
    setKinds((list) => (checked ? [...new Set([...list, kind])] : list.filter((k) => k !== kind)));

  const save = async () => {
    setSaving(true);
    setError(null);
    setFields({});
    try {
      await api('PUT /api/settings/notifications', {
        body: { pushKinds: kinds, dailySummaryEmail: daily, dailySummaryTime: time, reportEmails: splitEmails(emails) },
      });
      toast.good('Notifications saved.');
    } catch (err) {
      if (err instanceof ApiError) setFields(err.fields);
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div class="stack">
      <fieldset class="notify-kinds" disabled={!props.canEdit}>
        <legend>Send a notification when</legend>
        {KINDS.map((k) => (
          <Checkbox key={k.kind} label={k.label} help={k.help} checked={kinds.includes(k.kind)} onChecked={(c) => toggle(k.kind, c)} disabled={!props.canEdit} />
        ))}
      </fieldset>
      <Switch
        label="Daily summary email"
        help="One short email a day with everything that happened. Only sent on days with news."
        checked={daily}
        disabled={!props.canEdit}
        onChecked={setDaily}
      />
      {daily && <TextField label="Send it at" type="time" value={time} onValue={setTime} disabled={!props.canEdit} error={fields.dailySummaryTime} help="In your company’s time zone." />}
      <TextArea
        label="Who gets the weekly report and the summary"
        help="One email address per line."
        value={emails}
        onValue={setEmails}
        rows={3}
        disabled={!props.canEdit}
        error={fields.reportEmails}
      />
      {error && (
        <Banner tone="problem" inline>
          {error}
        </Banner>
      )}
      {props.canEdit ? (
        <div>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Save notifications
          </Button>
        </div>
      ) : (
        <p class="muted">Only the owner can change these.</p>
      )}
    </div>
  );
}

export default function Section() {
  const settings = useApi('GET /api/settings');
  const canEdit = useCan('owner');
  return (
    <Card title="Notifications">
      <div class="stack-lg">
        <DeviceSwitch />
        {settings.error && !settings.data ? (
          <Banner tone="problem" inline actions={<Button size="sm" onClick={() => void settings.reload()}>Try again</Button>}>
            {settings.error.message}
          </Banner>
        ) : !settings.data ? (
          <Skeleton lines={5} label="Loading notification settings" />
        ) : (
          <Preferences initial={settings.data.notifications} canEdit={canEdit} />
        )}
      </div>
    </Card>
  );
}
