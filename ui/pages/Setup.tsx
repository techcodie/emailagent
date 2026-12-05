/**
 * The setup wizard. With no owner yet it opens on a welcome screen: set up the company, or look
 * around with demo data. Then the owner walks through short steps, one per screen. Every step but
 * the company can be skipped and finished later in Settings, so nobody gets stuck.
 */
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import type { InviteResult, SetupState, SetupStepId } from '../../src/api/contract.js';
import { Banner, Button, Card, Checkbox, Icon, IconButton, Skeleton, TextField, useToast, type IconName } from '../components/index.js';
import { api, setCsrfToken } from '../lib/api.js';
import { count } from '../lib/format.js';
import { useApi } from '../lib/hooks.js';
import { navigate, useQueryParam } from '../lib/router.js';
import { useSession } from '../lib/session.js';
import { ImportWizard } from './contacts/ImportWizard.js';
import { DiscoverPanel } from './features/DiscoverPanel.js';
import { ClaudeForm, CompanyForm, EmailForm, FormError, LogoField, ScheduleForm, useSaving } from './settings/forms.js';
import { InviteLink } from './settings/Team.js';
import './settings/settings.css';
import { MIN_PASSWORD_LENGTH } from '../../src/auth/password-rules.js';

type WizardStep = Exclude<SetupStepId, 'owner'>;

const WIZARD: ReadonlyArray<{ id: WizardStep; title: string; lead: string }> = [
  { id: 'company', title: 'Your company', lead: 'This goes in every email footer and gives the app your colours.' },
  { id: 'email', title: 'Your email account', lead: 'Where the weekly emails are sent from. “Emails as files” lets you try everything safely first.' },
  { id: 'claude', title: 'Claude', lead: 'Claude writes the drafts and sorts replies. You can start without it and add it later.' },
  { id: 'approvers', title: 'Who approves emails', lead: 'Nothing is sent until one of these people says OK.' },
  { id: 'schedule', title: 'When to send', lead: 'Pick the days and time for the weekly email.' },
  { id: 'contacts', title: 'Your contacts', lead: 'Bring in the people who agreed to hear from you.' },
  { id: 'features', title: 'What to write about', lead: 'Each weekly email talks about one feature of your website.' },
  { id: 'done', title: 'You are all set', lead: 'Here is what happens next.' },
];

export default function Page(props: { params: Record<string, string> }) {
  const { info } = useSession();
  if (!info) return <Skeleton lines={6} label="Loading" />;
  if (info.setup.needsOwner) return <Welcome needsSetupCode={info.setup.needsSetupCode} />;
  if (info.user?.role !== 'owner') {
    return (
      <Card class="wizard-card">
        <h1>Setup is done by the owner</h1>
        <p class="lead">Ask the owner of this app to finish setting it up. You can still look around.</p>
        <Button variant="primary" href="/">
          Go to Home
        </Button>
      </Card>
    );
  }
  const step = WIZARD.find((s) => s.id === props.params.step)?.id ?? null;
  return <Wizard step={step} />;
}

/* ------------------------------------------------------------------ welcome and owner account */

function Welcome(props: { needsSetupCode: boolean }) {
  const [choice, setChoice] = useState<'company' | 'demo' | null>(null);
  if (!choice) {
    return (
      <div class="stack-lg">
        <div class="stack-sm" style={{ textAlign: 'center' }}>
          <h1 style={{ fontSize: 'var(--t6)', margin: 0, letterSpacing: '-0.02em' }}>Welcome</h1>
          <p class="section-lead">Weekly emails to people who agreed to hear from you, written for you and sent only after your OK.</p>
        </div>
        <div class="choice-grid choice-grid-2">
          <WelcomeChoice icon="flag" title="Set up my company" text="About 5 minutes. You can skip any step and come back." onPick={() => setChoice('company')} />
          <WelcomeChoice icon="eye" title="Look around with demo data" text="A made-up company with contacts, emails and replies. Nothing is ever sent. Remove it in one click." onPick={() => setChoice('demo')} />
        </div>
      </div>
    );
  }
  return <OwnerForm demo={choice === 'demo'} needsSetupCode={props.needsSetupCode} onBack={() => setChoice(null)} />;
}

function WelcomeChoice(props: { icon: IconName; title: string; text: string; onPick: () => void }) {
  return (
    <button type="button" class="choice choice-lg" onClick={props.onPick}>
      <Icon name={props.icon} size="lg" />
      <span class="choice-title">{props.title}</span>
      <span class="choice-text">{props.text}</span>
    </button>
  );
}

function OwnerForm(props: { demo: boolean; needsSetupCode: boolean; onBack: () => void }) {
  const { setSession } = useSession();
  const toast = useToast();
  const saving = useSaving();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // A link such as /setup?code=5GQ2-878J fills the setup code in.
  const [code, setCode] = useState(useQueryParam('code') ?? '');

  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(async () => {
      const owner = await api('POST /api/setup/owner', { body: { name: name.trim(), email: email.trim(), password, ...(props.needsSetupCode ? { setupCode: code.trim() } : {}) } });
      if (!props.demo) {
        setSession(owner);
        navigate('/setup/company');
        return;
      }
      // The new session's token is needed for the next call; the session itself is set once the demo is in.
      setCsrfToken(owner.csrfToken);
      try {
        setSession(await api('POST /api/setup/demo'));
        navigate('/');
      } catch {
        setSession(owner);
        toast.problem('The demo data could not be loaded. You can set up your company instead.');
        navigate('/setup/company');
      }
    });
  };

  return (
    <Card class="wizard-card">
      <form class="stack" onSubmit={submit} noValidate>
        <div>
          <h1>Create your owner account</h1>
          <p class="lead">{props.demo ? 'You will sign in with this to look around. Demo data is loaded next.' : 'The owner can change every setting and invite the team.'}</p>
        </div>
        <FormError error={saving.error} />
        <TextField label="Your name" value={name} onValue={setName} autoComplete="name" required autoFocus error={saving.fields.name} />
        <TextField label="Your email address" type="email" value={email} onValue={setEmail} autoComplete="email" required error={saving.fields.email} />
        <TextField label="Password" type="password" value={password} onValue={setPassword} autoComplete="new-password" required help={`At least ${MIN_PASSWORD_LENGTH} characters. A short sentence works well.`} error={saving.fields.password} />
        {props.needsSetupCode && (
          <TextField
            label="Setup code"
            value={code}
            onValue={setCode}
            autoComplete="one-time-code"
            required
            help="For safety, setting up from a phone or another computer needs this code. It is shown on the computer where the app was started."
            error={saving.fields.setupCode}
          />
        )}
        <div class="wizard-foot">
          <Button variant="quiet" icon="arrow-left" onClick={props.onBack}>
            Back
          </Button>
          <Button variant="primary" type="submit" loading={saving.busy} iconRight="arrow-right">
            {props.demo ? 'Create account and load demo' : 'Create account'}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/* ------------------------------------------------------------------ the steps */

function Wizard(props: { step: WizardStep | null }) {
  const { refresh } = useSession();
  const toast = useToast();
  const setup = useApi('GET /api/setup');
  const [skipping, setSkipping] = useState(false);
  const state = setup.data;
  if (!state) {
    return (
      <Card class="wizard-card">
        {setup.error ? (
          <Banner tone="problem" inline actions={<Button size="sm" onClick={() => void setup.reload()}>Try again</Button>}>
            {setup.error.message}
          </Banner>
        ) : (
          <Skeleton lines={6} label="Loading setup" />
        )}
      </Card>
    );
  }
  const next = state.summary.nextStep;
  const currentId: WizardStep = props.step ?? (next && next !== 'owner' ? next : 'company');
  const index = Math.max(0, WIZARD.findIndex((s) => s.id === currentId));
  const def = WIZARD[index] ?? WIZARD[0]!;
  const statusOf = (id: SetupStepId) => state.steps.find((s) => s.id === id)?.status ?? 'todo';

  const goTo = (id: WizardStep) => {
    navigate(`/setup/${id}`);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0 });
  };
  const advance = (fresh?: SetupState) => {
    if (fresh) setup.setData(fresh);
    void refresh();
    const following = WIZARD[index + 1];
    if (following) goTo(following.id);
  };
  const skip = async () => {
    setSkipping(true);
    try {
      advance(await api('POST /api/setup/skip', { body: { step: def.id } }));
    } catch (err) {
      toast.problem(err instanceof Error ? err.message : 'Could not skip this step.');
    } finally {
      setSkipping(false);
    }
  };
  const skippable = def.id !== 'company' && def.id !== 'done';
  const back = index > 0 ? WIZARD[index - 1] : undefined;
  const footer = (primary?: ComponentChildren, allowSkip = true) => (
    <div class="wizard-foot">
      {back ? (
        <Button variant="quiet" icon="arrow-left" onClick={() => goTo(back.id)}>
          Back
        </Button>
      ) : (
        <span />
      )}
      <div class="row">
        {skippable && allowSkip && (
          <Button variant="quiet" loading={skipping} onClick={() => void skip()}>
            Skip for now
          </Button>
        )}
        {primary}
      </div>
    </div>
  );
  // Forms bring their own save button; the wizard adds Back and Skip next to it.
  const actions = (
    <>
      {back && (
        <Button variant="quiet" icon="arrow-left" class="wizard-back" onClick={() => goTo(back.id)}>
          Back
        </Button>
      )}
      <span class="wizard-grow" />
      {skippable && (
        <Button variant="quiet" loading={skipping} onClick={() => void skip()}>
          Skip for now
        </Button>
      )}
    </>
  );

  return (
    <div>
      <div class="wizard-progress" role="img" aria-label={`Step ${index + 1} of ${WIZARD.length}: ${def.title}`}>
        {WIZARD.map((s, i) => (
          <span key={s.id} class={`wizard-dot ${i === index ? 'current' : statusOf(s.id) !== 'todo' || i < index ? 'done' : ''}`} />
        ))}
      </div>
      <Card class="wizard-card">
        <p class="cell-sub" style={{ margin: '0 0 4px' }}>
          Step {index + 1} of {WIZARD.length}
        </p>
        <h1>{def.title}</h1>
        {def.lead && <p class="lead">{def.lead}</p>}
        {statusOf(def.id) === 'from_server' && (
          <Banner tone="info" inline icon="lock">
            The server already sets this step, so there is nothing to do here.
          </Banner>
        )}

        {def.id === 'company' && (
          <CompanyForm
            key="company"
            initial={state.company}
            clearDefaults
            submitLabel="Save and continue"
            logo={<LogoField logoUrl={state.company.logoUrl} onChanged={() => void setup.reload().then(refresh)} />}
            onSave={async (input) => advance(await api('POST /api/setup/company', { body: input }))}
            extraActions={actions}
          />
        )}
        {def.id === 'email' && <EmailForm key="email" initial={{ ...state.email, fromName: !state.email.fromName || state.email.fromName === 'Your company' ? state.company.companyName : state.email.fromName }} submitLabel="Save and continue" onSave={async (input) => advance(await api('POST /api/setup/email', { body: input }))} extraActions={actions} />}
        {def.id === 'claude' && <ClaudeForm key="claude" initial={state.claude} submitLabel="Save and continue" onSave={async (input) => advance(await api('POST /api/setup/claude', { body: input }))} extraActions={actions} />}
        {def.id === 'approvers' && <ApproversStep state={state} onDone={advance} footer={footer} />}
        {def.id === 'schedule' && <ScheduleForm key="schedule" initial={state.schedule} submitLabel="Save and continue" onSave={async (input) => advance(await api('POST /api/setup/schedule', { body: input }))} extraActions={actions} />}
        {def.id === 'contacts' &&
          (state.contactsCount > 0 ? (
            <>
              <Banner tone="good" inline icon="check-circle">
                You have {count(state.contactsCount, 'contact')}. You can import more any time from Contacts.
              </Banner>
              {footer(
                <Button variant="primary" iconRight="arrow-right" onClick={() => advance()}>
                  Continue
                </Button>,
              )}
            </>
          ) : (
            <>
              <ImportWizard doneLabel="Continue" onDone={() => void setup.reload().then(() => advance())} />
              {footer()}
            </>
          ))}
        {def.id === 'features' &&
          (state.featuresCount > 0 ? (
            <>
              <Banner tone="good" inline icon="check-circle">
                You have {count(state.featuresCount, 'feature')}. Add or change them any time from Features.
              </Banner>
              {footer(
                <Button variant="primary" iconRight="arrow-right" onClick={() => advance()}>
                  Continue
                </Button>,
              )}
            </>
          ) : (
            <>
              <DiscoverPanel owner={state.company.companyName} saveLabel="Add and continue" onSaved={() => void setup.reload().then(() => advance())} />
              <p class="muted">
                Prefer to type them in? Skip this step and use <strong>Features</strong>, <strong>Add a feature</strong>.
              </p>
              {footer()}
            </>
          ))}
        {def.id === 'done' && <DoneStep state={state} back={back ? () => goTo(back.id) : undefined} />}
      </Card>
    </div>
  );
}

interface Person {
  name: string;
  email: string;
}

function ApproversStep(props: { state: SetupState; onDone: (state: SetupState) => void; footer: (primary?: ComponentChildren, allowSkip?: boolean) => ComponentChildren }) {
  const saving = useSaving();
  const [includeMe, setIncludeMe] = useState(true);
  const [people, setPeople] = useState<Person[]>([]);
  const [invites, setInvites] = useState<{ state: SetupState; links: InviteResult[] } | null>(null);
  const others = props.state.approvers.filter((u) => u.role !== 'owner');

  const save = () =>
    void saving.run(async () => {
      const filled = people.filter((p) => p.name.trim() || p.email.trim()).map((p) => ({ name: p.name.trim(), email: p.email.trim() }));
      const result = await api('POST /api/setup/approvers', { body: { includeMe, others: filled } });
      if (result.invites.length === 0) props.onDone(result.state);
      else setInvites({ state: result.state, links: result.invites });
    });

  if (invites) {
    return (
      <div class="stack">
        <p class="section-lead">Send each person their link. It works once and ends in 7 days; they choose their own password.</p>
        {invites.links.map((invite) => (
          <InviteLink key={invite.user.id} result={invite} />
        ))}
        {props.footer(
          <Button variant="primary" iconRight="arrow-right" onClick={() => props.onDone(invites.state)}>
            Continue
          </Button>,
          false,
        )}
      </div>
    );
  }

  return (
    <div class="stack">
      <FormError error={saving.error} />
      <Checkbox label="I approve emails too" help="You get a note when an email is waiting for your OK." checked={includeMe} onChecked={setIncludeMe} />
      {others.length > 0 && (
        <p class="muted">
          Already approving: {others.map((u) => u.name).join(', ')}.
        </p>
      )}
      {people.map((p, i) => (
        <div class="form-grid" key={i} style={{ alignItems: 'end', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr) auto' }}>
          <TextField label="Name" value={p.name} onValue={(v) => setPeople(people.map((x, j) => (j === i ? { ...x, name: v } : x)))} error={saving.fields[`others.${i}.name`]} />
          <TextField label="Email address" type="email" value={p.email} onValue={(v) => setPeople(people.map((x, j) => (j === i ? { ...x, email: v } : x)))} error={saving.fields[`others.${i}.email`]} />
          <IconButton icon="x" label={`Remove ${p.name || 'this person'}`} onClick={() => setPeople(people.filter((_, j) => j !== i))} />
        </div>
      ))}
      <div>
        <Button variant="secondary" icon="plus" onClick={() => setPeople([...people, { name: '', email: '' }])}>
          {people.length === 0 ? 'Add someone else who approves' : 'Add another person'}
        </Button>
      </div>
      {!includeMe && people.length === 0 && others.length === 0 && (
        <Banner tone="attention" inline>
          Someone has to approve emails. Keep yourself ticked or add a person.
        </Banner>
      )}
      {props.footer(
        <Button variant="primary" iconRight="arrow-right" loading={saving.busy} disabled={!includeMe && people.length === 0 && others.length === 0} onClick={save}>
          Save and continue
        </Button>,
      )}
    </div>
  );
}

function DoneStep(props: { state: SetupState; back?: () => void }) {
  const { refresh } = useSession();
  const saving = useSaving();
  const skipped = props.state.steps.filter((s) => s.status === 'skipped');
  const finish = () =>
    void saving.run(async () => {
      await api('POST /api/setup/finish');
      await refresh();
      navigate('/');
    });
  return (
    <div class="stack">
      <ul class="next-list">
        <li>
          <Icon name="check-circle" size="sm" />
          <span>Each week, on your schedule, one email is written for one of your groups (they take turns), and it waits for your OK.</span>
        </li>
        <li>
          <Icon name="check-circle" size="sm" />
          <span>Only people who can be emailed get it, in small waves, and every email has an unsubscribe link.</span>
        </li>
        <li>
          <Icon name="check-circle" size="sm" />
          <span>Replies land in your Inbox, sorted, with a suggested answer you can send or change.</span>
        </li>
      </ul>
      {skipped.length > 0 && (
        <Banner tone="attention" inline>
          You skipped {count(skipped.length, 'step')}. Finish {skipped.length === 1 ? 'it' : 'them'} any time in Settings; Home will remind you.
        </Banner>
      )}
      <FormError error={saving.error} />
      <div class="wizard-foot">
        {props.back ? (
          <Button variant="quiet" icon="arrow-left" onClick={props.back}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <Button variant="primary" size="lg" loading={saving.busy} iconRight="arrow-right" onClick={finish}>
          Go to Home
        </Button>
      </div>
    </div>
  );
}
