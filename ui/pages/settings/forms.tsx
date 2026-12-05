/**
 * The forms behind both the setup wizard and Settings, so a field reads and behaves the same in
 * both places. Each form takes the saved values and an `onSave` that sends them; the wizard and
 * the Settings page only decide what happens afterwards.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type {
  ClaudeSettings,
  ClaudeSettingsInput,
  CompanySettings,
  CompanySettingsInput,
  EmailAccountInput,
  EmailAccountSettings,
  MailPreset,
  MailPresetId,
  MailSecurity,
  ScheduleInput,
  ScheduleSettings,
  TestResult,
  Weekday,
} from '../../../src/api/contract.js';
import { Banner, Button, Checkbox, Chip, Field, Icon, Select, Switch, TextField, useToast } from '../../components/index.js';
import { api, ApiError, errorMessage } from '../../lib/api.js';
import { count, formatRupees } from '../../lib/format.js';
import { useApi } from '../../lib/hooks.js';
import { ADVANCED_FIELDS, presetNeedsOwnUserName, smtpUserName } from './email-form.js';
import './settings.css';

export type Fields = Record<string, string>;

/** Runs a save and keeps its error and field messages for the form. */
export function useSaving() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Fields>({});
  const run = async (fn: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    setFields({});
    try {
      await fn();
      return true;
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setFields(err.fields);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, fields, run, setError };
}

export function FormError({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <Banner tone="problem" inline>
      {error}
    </Banner>
  );
}

export function ServerLocked() {
  return (
    <span class="locked-note">
      <Icon name="lock" size="sm" /> Set on the server
    </span>
  );
}

export function TestResultNote({ result }: { result: TestResult | null }) {
  if (!result) return null;
  return (
    <Banner tone={result.ok ? 'good' : 'problem'} inline icon={result.ok ? 'check-circle' : 'alert'}>
      <strong>{result.message}</strong>
      {result.hint && <div>{result.hint}</div>}
    </Banner>
  );
}

// ---------------------------------------------------------------------------
// Company
// ---------------------------------------------------------------------------

const SWATCHES = ['#5B4CDB', '#B4236C', '#C4321C', '#A35200', '#18794E', '#0F766E', '#0B6BCB', '#1B1B21'];

export function ColourPicker(props: { value: string; onValue: (v: string) => void; disabled?: boolean }) {
  const value = props.value.toUpperCase();
  return (
    <Field label="Brand colour" help="Used for buttons and links in the app and your emails.">
      {({ id }) => (
        <div class="swatches" role="radiogroup" aria-label="Brand colour" id={id}>
          {SWATCHES.map((c) => (
            <button key={c} type="button" class="swatch" role="radio" aria-checked={value === c} aria-label={c} style={{ background: c }} disabled={props.disabled} onClick={() => props.onValue(c)} />
          ))}
          <label class="swatch-custom">
            <input type="color" value={value} disabled={props.disabled} aria-label="Custom colour" onInput={(e) => props.onValue(e.currentTarget.value.toUpperCase())} />
            Custom
          </label>
        </div>
      )}
    </Field>
  );
}

export function companyInput(c: CompanySettings): CompanySettingsInput {
  return {
    companyName: c.companyName,
    description: c.description,
    website: c.website,
    legalName: c.legalName,
    postalAddress: c.postalAddress,
    privacyEmail: c.privacyEmail,
    brandColour: c.brandColour,
    segments: c.segments.map((s) => ({ id: s.id, label: s.label })),
  };
}

export function CompanyForm(props: {
  initial: CompanySettings;
  onSave: (input: CompanySettingsInput) => Promise<void>;
  submitLabel: string;
  logo?: ComponentChildren;
  extraActions?: ComponentChildren;
  /** The wizard clears the "Your company" placeholders so the fields start empty. */
  clearDefaults?: boolean;
}) {
  const start = companyInput(props.initial);
  if (props.clearDefaults) {
    if (start.companyName === 'Your company') start.companyName = '';
    if (start.legalName === 'Your company') start.legalName = '';
    if (start.postalAddress === 'Address not set yet') start.postalAddress = '';
    if (start.description === 'a company in India') start.description = '';
    if (start.website === 'https://www.example.com/') start.website = '';
    // Every email's footer prints it, so a made-up address must never look filled in.
    if (/@example\.(com|net|org)$/i.test(start.privacyEmail)) start.privacyEmail = '';
  }
  const [form, setForm] = useState<CompanySettingsInput>(start);
  const saving = useSaving();
  const locked = new Set(props.initial.lockedFields);
  const set = <K extends keyof CompanySettingsInput>(key: K, value: CompanySettingsInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  const help = (key: string, text?: string) => (locked.has(key) ? <ServerLocked /> : text);
  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(() => props.onSave(form));
  };
  return (
    <form class="stack-lg" onSubmit={submit} noValidate>
      <FormError error={saving.error} />
      <div class="form-grid">
        <TextField label="Company name" value={form.companyName} onValue={(v) => set('companyName', v)} readOnly={locked.has('companyName')} help={help('companyName')} error={saving.fields.companyName} autoComplete="organization" />
        <TextField label="Website" type="url" inputMode="url" placeholder="www.yourcompany.in" value={form.website} onValue={(v) => set('website', v)} readOnly={locked.has('website')} help={help('website', 'Facts in your emails come only from this website.')} error={saving.fields.website} />
        <TextField class="span-2" label="One line about the company" placeholder="an online costume platform for film and fashion teams in India" value={form.description} onValue={(v) => set('description', v)} readOnly={locked.has('description')} help={help('description', 'Claude uses this to write in your voice.')} error={saving.fields.description} maxLength={300} />
        <TextField label="Legal name" placeholder="Your Company Private Limited" value={form.legalName} onValue={(v) => set('legalName', v)} readOnly={locked.has('legalName')} help={help('legalName', 'Shown at the bottom of every email.')} error={saving.fields.legalName} />
        <TextField label="Privacy email" type="email" value={form.privacyEmail} onValue={(v) => set('privacyEmail', v)} readOnly={locked.has('privacyEmail')} help={help('privacyEmail', 'Where people can ask about their data.')} error={saving.fields.privacyEmail} />
        <TextField class="span-2" label="Postal address" value={form.postalAddress} onValue={(v) => set('postalAddress', v)} readOnly={locked.has('postalAddress')} help={help('postalAddress', 'The law asks for it at the bottom of every email.')} error={saving.fields.postalAddress} autoComplete="street-address" />
      </div>
      <ColourPicker value={form.brandColour} onValue={(v) => set('brandColour', v)} disabled={locked.has('brandColour')} />
      {props.logo}
      <GroupsEditor value={form.segments} counts={props.initial.segments} onValue={(v) => set('segments', v)} locked={locked.has('segments')} error={saving.fields.segments} />
      <div class="form-actions">
        <Button type="submit" variant="primary" loading={saving.busy}>
          {props.submitLabel}
        </Button>
        {props.extraActions}
      </div>
    </form>
  );
}

function GroupsEditor(props: { value: CompanySettingsInput['segments']; counts: CompanySettings['segments']; onValue: (v: CompanySettingsInput['segments']) => void; locked: boolean; error?: string }) {
  const update = (i: number, label: string) => props.onValue(props.value.map((s, j) => (j === i ? { ...s, label } : s)));
  return (
    <Field label="Groups of contacts" help={props.locked ? <ServerLocked /> : 'Each weekly email goes to one group, for example fashion labels or film teams.'} error={props.error}>
      {() => (
        <div class="stack-sm">
          {props.value.map((s, i) => {
            const known = props.counts.find((c) => c.id === s.id);
            return (
              <div class="row" key={s.id ?? `new-${i}`}>
                <input class="input grow" aria-label={`Group ${i + 1}`} value={s.label} readOnly={props.locked} onInput={(e) => update(i, e.currentTarget.value)} />
                {known && <span class="cell-sub nowrap">{count(known.contacts, 'contact')}</span>}
                {!props.locked && props.value.length > 1 && !(known && known.contacts > 0) && (
                  <Button size="sm" variant="quiet" icon="trash" aria-label={`Remove ${s.label || 'group'}`} onClick={() => props.onValue(props.value.filter((_, j) => j !== i))} />
                )}
              </div>
            );
          })}
          {!props.locked && props.value.length < 20 && (
            <div>
              <Button size="sm" variant="quiet" icon="plus" onClick={() => props.onValue([...props.value, { label: '' }])}>
                Add a group
              </Button>
            </div>
          )}
        </div>
      )}
    </Field>
  );
}

/** Logo upload with a preview. PNG or JPEG up to 512 KB. */
export function LogoField(props: { logoUrl: string | null; onChanged: () => void }) {
  const toast = useToast();
  const saving = useSaving();
  const upload = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg)$/.test(file.type)) return saving.setError('Please choose a PNG or JPEG picture.');
    if (file.size > 512 * 1024) return saving.setError('That picture is larger than 512 KB. Please choose a smaller one.');
    const reader = new FileReader();
    reader.onload = () =>
      void saving.run(async () => {
        await api('POST /api/settings/logo', { body: { dataUrl: String(reader.result) } });
        toast.good('Logo saved.');
        props.onChanged();
      });
    reader.readAsDataURL(file);
  };
  return (
    <Field label="Logo" optional help="PNG or JPEG, up to 512 KB. A square picture looks best." error={saving.error}>
      {({ id }) => (
        <div class="logo-row">
          <span class="logo-preview">{props.logoUrl ? <img src={props.logoUrl} alt="Your logo" /> : <Icon name="image" />}</span>
          <label class="btn btn-secondary" htmlFor={id}>
            <Icon name="upload" size="sm" /> {props.logoUrl ? 'Change logo' : 'Upload logo'}
          </label>
          <input id={id} type="file" accept="image/png,image/jpeg" class="visually-hidden" onChange={(e) => upload(e.currentTarget.files?.[0])} />
          {props.logoUrl && (
            <Button
              variant="quiet"
              size="sm"
              loading={saving.busy}
              onClick={() =>
                void saving.run(async () => {
                  await api('DELETE /api/settings/logo');
                  props.onChanged();
                })
              }
            >
              Remove
            </Button>
          )}
        </div>
      )}
    </Field>
  );
}

// ---------------------------------------------------------------------------
// Email account
// ---------------------------------------------------------------------------

const SECURITY_OPTIONS = [
  { value: 'tls' as MailSecurity, label: 'TLS (usually port 465 or 993)' },
  { value: 'starttls' as MailSecurity, label: 'STARTTLS (usually port 587)' },
];

interface ServerForm {
  host: string;
  port: string;
  security: MailSecurity;
  username: string;
  password: string;
}

function serverForm(s: EmailAccountSettings['smtp'] | null, fallback: MailPreset['smtp'] | null, defaultPort: number): ServerForm {
  return {
    host: s?.host ?? fallback?.host ?? '',
    port: String(s?.port ?? fallback?.port ?? defaultPort),
    security: s?.security ?? fallback?.security ?? 'tls',
    username: s?.username ?? '',
    password: '',
  };
}

function passwordHelp(saved: { saved: boolean; endsWith: string | null } | undefined): string | undefined {
  if (!saved?.saved) return undefined;
  return saved.endsWith ? `Saved, ends in ${saved.endsWith}. Leave empty to keep it.` : 'Saved. Leave empty to keep it.';
}

export function EmailForm(props: { initial: EmailAccountSettings; onSave: (input: EmailAccountInput) => Promise<void>; submitLabel: string; extraActions?: ComponentChildren; onSaved?: () => void }) {
  const presets = useApi('GET /api/settings/mail-presets');
  const init = props.initial;
  const [mode, setMode] = useState<'file' | 'smtp'>(init.mode);
  const [preset, setPreset] = useState<MailPresetId | null>(init.preset);
  const [fromName, setFromName] = useState(init.fromName);
  const [fromEmail, setFromEmail] = useState(init.fromEmail === 'hello@example.com' ? '' : init.fromEmail);
  const [replyTo, setReplyTo] = useState(init.replyTo ?? '');
  const [smtp, setSmtp] = useState<ServerForm>(serverForm(init.smtp, null, 465));
  const [inboxOn, setInboxOn] = useState(init.imap !== null);
  const [imap, setImap] = useState<ServerForm & { folder: string }>({ ...serverForm(init.imap, null, 993), folder: init.imap?.folder ?? 'INBOX' });
  const [sameLogin, setSameLogin] = useState(!init.imap || init.imap.username === init.smtp?.username);
  const [sendResult, setSendResult] = useState<TestResult | null>(null);
  const [inboxResult, setInboxResult] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState<'send' | 'inbox' | null>(null);
  const saving = useSaving();
  const locked = new Set(init.lockedFields);
  const chosen = presets.data?.find((p) => p.id === preset) ?? null;
  // A preset fills in every server field, so the owner sees only the password; the rest waits under
  // "Advanced settings", which opens by itself when a check fails or a hidden field has a problem.
  const simple = chosen !== null && chosen.id !== 'other' && chosen.smtp !== null;
  const loginIsAddress = simple && !presetNeedsOwnUserName(chosen.id);
  // Amazon SES only sends, so its reply mailbox is another provider's and stays in view.
  const imapFilled = simple && chosen.imap !== null;
  const hiddenProblem = ADVANCED_FIELDS.some((f) => saving.fields[f]);
  const failing = sendResult?.ok === false || inboxResult?.ok === false || hiddenProblem;
  const [advancedOpen, setAdvancedOpen] = useState(false);
  useEffect(() => {
    if (failing) setAdvancedOpen(true);
  }, [failing]);
  const smtpUser = (): string => smtpUserName(smtp.username, fromEmail, loginIsAddress);

  const pick = (p: MailPreset) => {
    setPreset(p.id);
    setMode('smtp');
    if (p.smtp) setSmtp((s) => ({ ...s, host: p.smtp?.host ?? '', port: String(p.smtp?.port ?? 465), security: p.smtp?.security ?? 'tls' }));
    if (p.imap) {
      setInboxOn(true);
      setSameLogin(true);
      setImap((s) => ({ ...s, host: p.imap?.host ?? '', port: String(p.imap?.port ?? 993), security: p.imap?.security ?? 'tls' }));
    } else if (p.id === 'ses') setSameLogin(false);
  };

  const imapInput = (): EmailAccountInput['imap'] =>
    inboxOn
      ? { host: imap.host.trim(), port: Number(imap.port) || 993, security: imap.security, username: sameLogin ? '' : imap.username.trim(), password: sameLogin ? undefined : imap.password || undefined, folder: imap.folder.trim() || undefined, sameAsSmtp: sameLogin }
      : null;

  const input = (): EmailAccountInput => ({
    mode,
    preset,
    fromName: fromName.trim(),
    fromEmail: fromEmail.trim(),
    replyTo: replyTo.trim() || null,
    ...(mode === 'smtp' ? { smtp: { host: smtp.host.trim(), port: Number(smtp.port) || 465, security: smtp.security, username: smtpUser(), password: smtp.password || undefined }, imap: imapInput() } : {}),
  });

  const save = async (): Promise<boolean> => saving.run(() => props.onSave(input()));
  const submit = (e: Event) => {
    e.preventDefault();
    void save().then((ok) => ok && props.onSaved?.());
  };
  const testSend = async () => {
    setTesting('send');
    setSendResult(null);
    try {
      if (await save()) setSendResult(await api('POST /api/settings/email/test-send', { body: {} }));
    } catch (err) {
      setSendResult({ ok: false, message: errorMessage(err), hint: null });
    } finally {
      setTesting(null);
    }
  };
  const testInbox = async () => {
    setTesting('inbox');
    setInboxResult(null);
    try {
      const imapBody = imapInput();
      setInboxResult(await api('POST /api/inbox/test-connection', { body: imapBody ? { imap: sameLogin ? { ...imapBody, username: smtpUser(), password: smtp.password || undefined } : imapBody } : {} }));
    } catch (err) {
      setInboxResult({ ok: false, message: err instanceof ApiError && err.status === 404 ? 'The inbox check is not available yet.' : errorMessage(err), hint: null });
    } finally {
      setTesting(null);
    }
  };

  const smtpServerFields = (
    <>
      <TextField label="Server" placeholder="smtp.yourprovider.com" value={smtp.host} onValue={(v) => setSmtp({ ...smtp, host: v })} error={saving.fields['smtp.host']} />
      <TextField label="Port" type="number" inputMode="numeric" value={smtp.port} onValue={(v) => setSmtp({ ...smtp, port: v })} error={saving.fields['smtp.port']} />
      <Select label="Security" value={smtp.security} options={SECURITY_OPTIONS} onValue={(v) => setSmtp({ ...smtp, security: v })} />
    </>
  );
  const userField = (
    <TextField
      label="User name"
      autoComplete="username"
      placeholder={loginIsAddress ? fromEmail.trim() || 'Your full email address' : preset === 'ses' ? 'The SMTP user name Amazon shows' : 'Usually your full email address'}
      value={smtp.username}
      onValue={(v) => setSmtp({ ...smtp, username: v })}
      help={loginIsAddress && !smtp.username.trim() ? 'Your sender address is used.' : undefined}
      error={saving.fields['smtp.username']}
    />
  );
  const passwordField = (
    <TextField class={simple && !loginIsAddress ? undefined : 'span-2'} label={chosen?.needsAppPassword ? 'App password' : 'Password'} type="password" autoComplete="new-password" value={smtp.password} onValue={(v) => setSmtp({ ...smtp, password: v })} help={passwordHelp(init.smtp?.password)} error={saving.fields['smtp.password']} />
  );
  const inboxSwitch = (
    <Switch label="Show replies in the app" help={preset === 'ses' ? 'Amazon SES only sends. Add the mailbox your replies go to, for example on Zoho or Gmail.' : 'The app reads this mailbox every 2 minutes and keeps only replies to your emails.'} checked={inboxOn} onChecked={setInboxOn} />
  );
  const imapFields = (
    <div class="form-grid">
      <TextField label="Inbox server (IMAP)" placeholder="imap.yourprovider.com" value={imap.host} onValue={(v) => setImap({ ...imap, host: v })} error={saving.fields['imap.host']} />
      <TextField label="Port" type="number" inputMode="numeric" value={imap.port} onValue={(v) => setImap({ ...imap, port: v })} />
      <Select label="Security" value={imap.security} options={SECURITY_OPTIONS} onValue={(v) => setImap({ ...imap, security: v })} />
      <TextField label="Folder" value={imap.folder} onValue={(v) => setImap({ ...imap, folder: v })} help="Usually INBOX." />
      <Checkbox class="span-2" label="Use the same user name and password as for sending" checked={sameLogin} onChecked={setSameLogin} />
      {!sameLogin && (
        <>
          <TextField label="User name" value={imap.username} onValue={(v) => setImap({ ...imap, username: v })} error={saving.fields['imap.username']} />
          <TextField label="Password" type="password" autoComplete="new-password" value={imap.password} onValue={(v) => setImap({ ...imap, password: v })} help={passwordHelp(init.imap?.password)} error={saving.fields['imap.password']} />
        </>
      )}
    </div>
  );

  return (
    <form class="stack-lg" onSubmit={submit} noValidate>
      <FormError error={saving.error} />
      <div class="choice-grid choice-grid-2" role="radiogroup" aria-label="How emails are sent">
        <button type="button" class="choice" role="radio" aria-checked={mode === 'smtp'} onClick={() => setMode('smtp')} disabled={locked.has('mode')}>
          <span class="choice-title">Connect my email account</span>
          <span class="choice-text">Emails go out from your own address, and replies show up in the app.</span>
        </button>
        <button type="button" class="choice" role="radio" aria-checked={mode === 'file'} onClick={() => setMode('file')} disabled={locked.has('mode')}>
          <span class="choice-title">Not now: keep emails as files</span>
          <span class="choice-text">Nothing is really sent. Good for trying the app first.</span>
        </button>
      </div>

      <div class="form-grid">
        <TextField label="Sender name" placeholder="Rangmanch Costumes" value={fromName} onValue={setFromName} error={saving.fields.fromName} readOnly={locked.has('fromName')} help={locked.has('fromName') ? <ServerLocked /> : undefined} />
        <TextField label="Sender address" type="email" placeholder="hello@yourcompany.in" value={fromEmail} onValue={setFromEmail} error={saving.fields.fromEmail} readOnly={locked.has('fromEmail')} help={locked.has('fromEmail') ? <ServerLocked /> : 'Emails come from this address.'} />
        <TextField class="span-2" label="Replies go to" optional type="email" placeholder="Leave empty to use the sender address" value={replyTo} onValue={setReplyTo} error={saving.fields.replyTo} />
      </div>

      {mode === 'smtp' && (
        <>
          <div class="stack-sm">
            <span class="field-label">Who provides your email?</span>
            <div class="choice-grid" role="radiogroup" aria-label="Email provider">
              {(presets.data ?? []).map((p) => (
                <button key={p.id} type="button" class="choice" role="radio" aria-checked={preset === p.id} onClick={() => pick(p)}>
                  <span class="choice-title">{p.label}</span>
                </button>
              ))}
            </div>
          </div>
          {chosen && (
            <div class="help-box">
              <h3>Where do I find this?</h3>
              <ol>
                {chosen.help.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ol>
              {chosen.helpUrl && (
                <p style={{ margin: 'var(--s3) 0 0' }}>
                  <a href={chosen.helpUrl} target="_blank" rel="noopener noreferrer">
                    {chosen.needsAppPassword ? 'Make an app password' : 'Open the help page'} <Icon name="external" size="sm" />
                  </a>
                </p>
              )}
            </div>
          )}
          {chosen?.warning && (
            <Banner tone="attention" inline>
              {chosen.warning}
            </Banner>
          )}
          {simple ? (
            <>
              {init.smtpFromServer ? (
                <Banner tone="info" inline icon="lock">
                  The sending server is set on the server.
                </Banner>
              ) : (
                <div class="form-grid">
                  {!loginIsAddress && userField}
                  {passwordField}
                </div>
              )}
              <div class="subsection stack">
                {inboxSwitch}
                {inboxOn && !imapFilled && imapFields}
              </div>
              {(!init.smtpFromServer || (inboxOn && imapFilled)) && (
                <details class="advanced" open={advancedOpen} onToggle={(e) => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}>
                  <summary>Advanced settings</summary>
                  <div class="stack advanced-body">
                    <p class="cell-sub" style={{ margin: 0 }}>Filled in for {chosen.label}. Change these only if your provider tells you to.</p>
                    {!init.smtpFromServer && (
                      <fieldset class="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                        <legend class="section-title">Sending server</legend>
                        <div class="form-grid">
                          {smtpServerFields}
                          {loginIsAddress && userField}
                        </div>
                      </fieldset>
                    )}
                    {inboxOn && imapFilled && (
                      <fieldset class="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                        <legend class="section-title">Inbox server</legend>
                        {imapFields}
                      </fieldset>
                    )}
                  </div>
                </details>
              )}
            </>
          ) : (
            <>
              {init.smtpFromServer ? (
                <Banner tone="info" inline icon="lock">
                  The sending server is set on the server.
                </Banner>
              ) : (
                <fieldset class="stack" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend class="section-title">Sending (SMTP)</legend>
                  <div class="form-grid">
                    {smtpServerFields}
                    {userField}
                    {passwordField}
                  </div>
                </fieldset>
              )}
              <div class="subsection stack">
                {inboxSwitch}
                {inboxOn && imapFields}
              </div>
            </>
          )}
        </>
      )}

      {/* The checks sit with the form; the row under them only saves and moves on. */}
      <div class="form-tests">
        <Button icon="send" loading={testing === 'send'} onClick={() => void testSend()}>
          Send me a test email
        </Button>
        {mode === 'smtp' && inboxOn && (
          <Button icon="inbox" loading={testing === 'inbox'} onClick={() => void testInbox()}>
            Check the inbox connection
          </Button>
        )}
      </div>
      <TestResultNote result={sendResult} />
      <TestResultNote result={inboxResult} />
      <div class="form-actions">
        <Button type="submit" variant="primary" loading={saving.busy && testing === null}>
          {props.submitLabel}
        </Button>
        {props.extraActions}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

export function ClaudeForm(props: { initial: ClaudeSettings; onSave: (input: ClaudeSettingsInput) => Promise<void>; submitLabel: string; extraActions?: ComponentChildren; showCost?: boolean }) {
  const [mode, setMode] = useState(props.initial.mode);
  const [key, setKey] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [checking, setChecking] = useState(false);
  const saving = useSaving();
  const keyLocked = props.initial.key.fromServer;
  const check = async () => {
    setChecking(true);
    setResult(null);
    try {
      if (key.trim()) await props.onSave({ mode: 'claude', apiKey: key.trim() });
      setResult(await api('POST /api/settings/claude/test'));
    } catch (err) {
      setResult({ ok: false, message: errorMessage(err), hint: null });
    } finally {
      setChecking(false);
    }
  };
  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(() => props.onSave(mode === 'claude' ? { mode, ...(key.trim() ? { apiKey: key.trim() } : {}) } : { mode }));
  };
  const status = props.initial.status;
  return (
    <form class="stack-lg" onSubmit={submit} noValidate>
      <FormError error={saving.error} />
      <div class="choice-grid choice-grid-2" role="radiogroup" aria-label="Writing with Claude">
        <button type="button" class="choice" role="radio" aria-checked={mode === 'claude'} onClick={() => setMode('claude')}>
          <span class="choice-title">Write with Claude</span>
          <span class="choice-text">Claude reads your website, writes the weekly email and suggests answers to replies. Recommended.</span>
        </button>
        <button type="button" class="choice" role="radio" aria-checked={mode === 'offline'} onClick={() => setMode('offline')}>
          <span class="choice-title">Try without AI for now</span>
          <span class="choice-text">Simple templates instead. You can switch Claude on any time.</span>
        </button>
      </div>
      {mode === 'claude' && (
        <div class="stack">
          {keyLocked ? (
            <Banner tone="info" inline icon="lock">
              The Claude key is set on the server{props.initial.key.endsWith ? `, ending in ${props.initial.key.endsWith}` : ''}.
            </Banner>
          ) : (
            <TextField
              label="Claude API key"
              type="password"
              autoComplete="off"
              placeholder={props.initial.key.saved ? '••••••••••••' : 'Paste your key here'}
              value={key}
              onValue={setKey}
              error={saving.fields.apiKey}
              help={
                props.initial.key.saved ? (
                  `Saved, ends in ${props.initial.key.endsWith ?? '••••'}. Paste a new key only to replace it.`
                ) : (
                  <>
                    Get one in the Claude Console under “API keys”:{' '}
                    <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">
                      open the Console <Icon name="external" size="sm" />
                    </a>
                  </>
                )
              }
            />
          )}
          <div class="row">
            <span class="muted">Status:</span>
            <Chip tone={status === 'ok' ? 'good' : status === 'failing' ? 'problem' : 'neutral'} dot>
              {status === 'ok' ? 'Working' : status === 'failing' ? 'Not working' : status === 'off' ? 'Off' : 'Not checked yet'}
            </Chip>
            {props.initial.lastError && <span class="cell-sub">{props.initial.lastError}</span>}
          </div>
        </div>
      )}
      {props.showCost && (
        <div class="row" style={{ gap: 'var(--s5)' }}>
          <div class="cell-main">
            <span class="cell-sub">AI cost this month</span>
            <strong>{formatRupees(props.initial.costThisMonthInr)}</strong>
          </div>
          <div class="cell-main">
            <span class="cell-sub">Most one weekly run may spend</span>
            <strong>{formatRupees(props.initial.budgetPerRunInr)}</strong>
          </div>
        </div>
      )}
      <TestResultNote result={result} />
      <div class="form-actions">
        <Button type="submit" variant="primary" loading={saving.busy}>
          {props.submitLabel}
        </Button>
        {mode === 'claude' && (
          <Button icon="check" loading={checking} onClick={() => void check()}>
            Check the key
          </Button>
        )}
        {props.extraActions}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

const DAYS: Array<{ value: Weekday; short: string; long: string }> = [
  { value: 'mon', short: 'Mon', long: 'Monday' },
  { value: 'tue', short: 'Tue', long: 'Tuesday' },
  { value: 'wed', short: 'Wed', long: 'Wednesday' },
  { value: 'thu', short: 'Thu', long: 'Thursday' },
  { value: 'fri', short: 'Fri', long: 'Friday' },
  { value: 'sat', short: 'Sat', long: 'Saturday' },
  { value: 'sun', short: 'Sun', long: 'Sunday' },
];
const DAY_OPTIONS = DAYS.map((d) => ({ value: d.value, label: d.long }));
const ZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Europe/London', 'America/New_York'];

/** The same sentence the server writes, so the preview updates as the person types. */
export function scheduleSentence(s: ScheduleInput): string {
  const name = (d: Weekday) => DAYS.find((x) => x.value === d)?.long ?? d;
  const days = DAYS.map((d) => d.value).filter((d) => s.sendDays.includes(d));
  const idx = days.map((d) => DAYS.findIndex((x) => x.value === d));
  const run = idx.every((v, i) => i === 0 || v === (idx[i - 1] ?? -2) + 1);
  const list = days.length > 2 && run ? `${name(days[0] as Weekday)} to ${name(days[days.length - 1] as Weekday)}` : days.map(name).join(days.length === 2 ? ' or ' : ', ');
  return `Every ${name(s.draftDay)} at ${s.draftTime} we write a draft. After your OK it goes out ${list || 'on no day yet'} at ${s.sendTime}.`;
}

export function ScheduleForm(props: { initial: ScheduleSettings; onSave: (input: ScheduleInput) => Promise<void>; submitLabel: string; extraActions?: ComponentChildren }) {
  const i = props.initial;
  const [form, setForm] = useState<ScheduleInput>({ timezone: i.timezone, draftDay: i.draftDay, draftTime: i.draftTime, sendDays: i.sendDays, sendTime: i.sendTime, reportDay: i.reportDay, reportTime: i.reportTime, approvalHours: i.approvalHours });
  const saving = useSaving();
  const locked = new Set(i.lockedFields);
  const set = <K extends keyof ScheduleInput>(key: K, value: ScheduleInput[K]) => setForm((f) => ({ ...f, [key]: value }));
  const toggleDay = (d: Weekday) => set('sendDays', form.sendDays.includes(d) ? form.sendDays.filter((x) => x !== d) : [...form.sendDays, d]);
  const zones = ZONES.includes(form.timezone) ? ZONES : [form.timezone, ...ZONES];
  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(() => props.onSave(form));
  };
  return (
    <form class="stack-lg" onSubmit={submit} noValidate>
      <FormError error={saving.error} />
      {i.advanced.custom && (
        <Banner tone="info" inline>
          Your server uses a custom timetable. Saving here replaces it with the simple one below.
        </Banner>
      )}
      <p class="sentence" aria-live="polite">
        {scheduleSentence(form)}
      </p>
      <div class="form-grid">
        <Select label="Write the draft on" value={form.draftDay} options={DAY_OPTIONS} onValue={(v) => set('draftDay', v)} disabled={locked.has('draftDay')} />
        <TextField label="At" type="time" value={form.draftTime} onValue={(v) => set('draftTime', v)} readOnly={locked.has('draftTime')} error={saving.fields.draftTime} />
      </div>
      <Field label="Send on these days" help={locked.has('sendDays') ? <ServerLocked /> : 'Only after your OK. Pick the days your customers read email.'} error={saving.fields.sendDays}>
        {() => (
          <div class="day-toggles" role="group" aria-label="Send days">
            {DAYS.map((d) => (
              <button key={d.value} type="button" class="day-toggle" aria-pressed={form.sendDays.includes(d.value)} aria-label={d.long} disabled={locked.has('sendDays')} onClick={() => toggleDay(d.value)}>
                {d.short}
              </button>
            ))}
          </div>
        )}
      </Field>
      <div class="form-grid">
        <TextField label="Sending starts at" type="time" value={form.sendTime} onValue={(v) => set('sendTime', v)} readOnly={locked.has('sendTime')} error={saving.fields.sendTime} />
        <Select
          label="Your OK is needed within"
          value={String(form.approvalHours)}
          options={[24, 48, 72, 96].map((h) => ({ value: String(h), label: `${h} hours` }))}
          onValue={(v) => set('approvalHours', Number(v))}
          disabled={locked.has('approvalHours')}
          help="After that the draft expires and nothing is sent."
        />
        <Select label="Weekly report on" value={form.reportDay} options={DAY_OPTIONS} onValue={(v) => set('reportDay', v)} disabled={locked.has('reportDay')} />
        <TextField label="At" type="time" value={form.reportTime} onValue={(v) => set('reportTime', v)} readOnly={locked.has('reportTime')} />
        <Select class="span-2" label="Time zone" value={form.timezone} options={zones.map((z) => ({ value: z, label: z === 'Asia/Kolkata' ? 'India (Asia/Kolkata)' : z }))} onValue={(v) => set('timezone', v)} disabled={locked.has('timezone')} />
      </div>
      <div class="form-actions">
        <Button type="submit" variant="primary" loading={saving.busy}>
          {props.submitLabel}
        </Button>
        {props.extraActions}
      </div>
    </form>
  );
}
