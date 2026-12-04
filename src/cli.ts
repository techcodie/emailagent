#!/usr/bin/env node
/**
 * The `outreach` command: the team's door to the agent. Every command calls the same core as the
 * scheduler, the web pages and the MCP server, so the safety rules never differ.
 * Exit codes: 0 done, 1 something failed, 2 the command was typed wrong.
 */
import { Resolver } from 'node:dns/promises';
import { constants as fsConstants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Cron } from 'croner';
import { ApprovalError, approvalSummary, approveCampaign, fingerprintOf, rejectCampaign, requestApproval } from './approval.js';
import { ConfigError, describeConfig, isEmail, loadConfig, loadEnvFile, mailFromDomain, type Config } from './config.js';
import { importContacts } from './contacts/import.js';
import { Store } from './db/store.js';
import { previewLinks, renderEmail, sampleRecipient } from './email/render.js';
import { discoverFromSitemap, eligibleImages, parseFeatures, pickNext } from './features.js';
import { AUTH_HELP } from './llm/anthropic.js';
import { LlmError, type LlmClient } from './llm/client.js';
import { cancelCampaign, describeFailure, draftCampaign, reviseDraft, type DraftEdits, type DraftResult } from './pipeline/run.js';
import { buildWeeklyReport, sendWeeklyReport } from './report.js';
import { SEND_TICK_CRON } from './scheduler.js';
import { pauseCampaign, resumeCampaign, runSendTick, type TickReport } from './send/worker.js';
import type { Campaign, SuppressionReason, Transport } from './types.js';
import { emailHash, normalizeEmail, randomSecret } from './util/crypto.js';
import { formatLocal, nextCronRun } from './util/time.js';
import { getUserByEmail, setPassword, toAuthUser } from './auth/users.js';
import { deleteUserSessions } from './auth/sessions.js';
import { generatePassword, passwordProblem } from './auth/passwords.js';
import { featuresFromStore } from './db/features-repo.js';
import { removeDemo, seedDemo } from './demo/index.js';
import { dispatchPushNow } from './jobs/push-dispatch.js';
import { createRuntime, type Runtime } from './runtime.js';
import { startRuntimeScheduler } from './scheduler.js';
import { ensureSetupCode } from './settings/first-run.js';
import { serverDepsFromRuntime, startServer } from './web/server.js';

const VERSION = '2.0.0';

class UsageError extends Error {}

type Values = Record<string, string | boolean | Array<string | boolean> | undefined>;
type OptionSpec = Record<string, { type: 'string' | 'boolean'; short?: string }>;

interface App {
  cfg: Config;
  store: Store;
  transport: Transport;
  llm: LlmClient | null;
  /** Version 2: settings saved in the app, merged with the environment (which wins). */
  runtime: Runtime;
}

interface Ctx {
  values: Values;
  args: string[];
  /** The folder the command was typed in: file arguments are read from here. */
  startDir: string;
  /** Loads the settings and opens the database, mail transport and AI client (once). */
  app(): App;
}

interface Command {
  usage: string;
  about: string;
  options?: OptionSpec;
  /** Positional arguments: [fewest, most]. */
  positionals?: [number, number];
  run(ctx: Ctx): Promise<number>;
}

const GROUPS = new Set(['contacts', 'features']);

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

/** Runs one command and returns its exit code. */
export async function runCli(argv: readonly string[]): Promise<number> {
  const startDir = process.cwd();
  const [first, second] = argv;
  if (first === undefined || first === 'help' || first === '--help' || first === '-h') {
    out(helpText());
    return first === undefined ? 2 : 0;
  }
  if (first === '--version' || first === '-v') {
    out(VERSION);
    return 0;
  }
  const grouped = GROUPS.has(first);
  const name = grouped ? `${first} ${second ?? ''}`.trim() : first;
  const command = COMMANDS[name];
  if (!command) {
    const hint = grouped ? `Use one of: ${subcommands(first).join(', ')}.` : 'Run "outreach help" for the list.';
    errOut(`Unknown command "outreach ${name}". ${hint}`);
    return 2;
  }

  let values: Values;
  let args: string[];
  try {
    const parsed = parseArgs({
      args: [...argv.slice(grouped ? 2 : 1)],
      options: { ...command.options, help: { type: 'boolean', short: 'h' } },
      allowPositionals: true,
      strict: true,
    });
    values = parsed.values;
    args = parsed.positionals;
  } catch (err) {
    errOut(`${errorText(err)}\nUsage: outreach ${command.usage}`);
    return 2;
  }
  if (values.help === true) {
    out(`Usage: outreach ${command.usage}\n\n${command.about}`);
    return 0;
  }
  const [fewest, most] = command.positionals ?? [0, 0];
  if (args.length < fewest || args.length > most) {
    errOut(`${args.length < fewest ? 'Missing an argument' : 'Too many arguments'}.\nUsage: outreach ${command.usage}`);
    return 2;
  }

  // One-shot commands print their own results; JSON logs (stderr) are for long-running ones.
  const longRunning = name === 'serve' || (name === 'worker' && values.once !== true);
  if (process.env.OUTREACH_SILENT === undefined && !longRunning) process.env.OUTREACH_SILENT = '1';

  let opened: App | null = null;
  const ctx: Ctx = { values, args, startDir, app: () => (opened ??= openApp()) };
  try {
    return await command.run(ctx);
  } catch (err) {
    return reportError(err, command);
  } finally {
    if (opened) await closeApp(opened);
  }
}

function reportError(err: unknown, command: Command): number {
  if (err instanceof UsageError) {
    errOut(`${err.message}\nUsage: outreach ${command.usage}`);
    return 2;
  }
  if (err instanceof ConfigError) {
    errOut(`Fix these settings in .env (or the file named by ENV_FILE):\n- ${err.problems.join('\n- ')}`);
    return 1;
  }
  if (err instanceof LlmError && err.kind === 'auth') {
    errOut(AUTH_HELP);
    return 1;
  }
  if (err instanceof ApprovalError) {
    errOut(err.message);
    return 1;
  }
  errOut(describeFailure(err));
  return 1;
}

/** Loads .env (relative paths in it are read from its folder) and checks every setting. */
function loadSettings(): Config {
  const envFile = loadEnvFile();
  if (envFile) process.chdir(dirname(envFile));
  try {
    return loadConfig();
  } catch (err) {
    if (err instanceof ConfigError && !envFile) {
      throw new Error(`No .env file in ${process.cwd()}. Run "outreach init" here first, or set ENV_FILE to your settings file.`);
    }
    throw err;
  }
}

/**
 * Opens the database first, then builds the effective config: first-run defaults, settings saved
 * in the app, then .env and the environment (which win). So a fresh folder needs no .env at all.
 */
function openApp(): App {
  const envFile = loadEnvFile();
  if (envFile) process.chdir(dirname(envFile));
  const runtime = createRuntime({ env: process.env });
  return {
    runtime,
    get cfg() {
      return runtime.cfg;
    },
    store: runtime.store,
    get transport() {
      return runtime.transport;
    },
    get llm() {
      return runtime.llm;
    },
  };
}

async function closeApp(app: App): Promise<void> {
  try {
    await app.transport.close?.();
  } finally {
    app.store.close();
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const COMMANDS: Record<string, Command> = {
  init: {
    usage: 'init',
    about: 'Creates .env from .env.example with a new random TOKEN_SECRET, and creates the database. Never overwrites an existing .env.',
    run: init,
  },
  check: {
    usage: 'check',
    about: 'Shows the settings (no secrets) and checks the features file, the mail mode, SPF and DMARC.',
    run: check,
  },
  'contacts import': {
    usage: 'contacts import <file.csv> [--segment <id>] [--dry-run]',
    about: 'Imports contacts. Rows with a consent record (Track A) can be emailed; all others are kept but never emailed (Track B).',
    options: { segment: { type: 'string' }, 'dry-run': { type: 'boolean' } },
    positionals: [1, 1],
    run: contactsImport,
  },
  'contacts stats': {
    usage: 'contacts stats',
    about: 'Counts per segment: contacts, consent, the "do not email" list.',
    run: contactsStats,
  },
  'contacts erase': {
    usage: 'contacts erase <email> --yes',
    about: "Deletes a person's contact and consent records (an erase request). The address stays on the \"do not email\" list as a one-way hash.",
    options: { yes: { type: 'boolean' } },
    positionals: [1, 1],
    run: contactsErase,
  },
  suppress: {
    usage: 'suppress <email> [--reason manual|remove_me_reply] [--note <text>]',
    about: 'Adds an address to the "do not email" list.',
    options: { reason: { type: 'string' }, note: { type: 'string' } },
    positionals: [1, 1],
    run: suppress,
  },
  unsuppress: {
    usage: 'unsuppress <email> --note <why>',
    about: 'Removes an address from the "do not email" list (only to fix a mistake). A withdrawn consent stays withdrawn.',
    options: { note: { type: 'string' } },
    positionals: [1, 1],
    run: unsuppress,
  },
  'features list': {
    usage: 'features list',
    about: 'The features file, when each feature last went to each segment, and the next pick.',
    run: featuresList,
  },
  'features discover': {
    usage: 'features discover',
    about: "Reads the site's sitemap.xml and lists pages no feature uses yet.",
    run: featuresDiscover,
  },
  draft: {
    usage: 'draft [--feature <id>] [--segment <id>] [--no-approval]',
    about: 'Drafts an email now (pick, read, facts, write, QA) and asks the approvers, unless --no-approval.',
    options: { feature: { type: 'string' }, segment: { type: 'string' }, 'no-approval': { type: 'boolean' } },
    run: draft,
  },
  show: {
    usage: 'show <id> [--html <file>]',
    about: 'Shows a campaign: wording, QA, facts, claim map. --html writes the email as a sample reader sees it.',
    options: { html: { type: 'string' } },
    positionals: [1, 1],
    run: show,
  },
  edit: {
    usage: 'edit <id> [--subject <text>] [--preheader <text>] [--paragraph1|2|3 <text>] [--link-text <text>] [--image <id|none>] [--image-alt <text>]',
    about: 'Changes the wording of a draft, blocked or pending campaign and checks it again. A pending campaign becomes a draft (old approval links stop working).',
    options: {
      subject: { type: 'string' },
      preheader: { type: 'string' },
      paragraph1: { type: 'string' },
      paragraph2: { type: 'string' },
      paragraph3: { type: 'string' },
      'link-text': { type: 'string' },
      image: { type: 'string' },
      'image-alt': { type: 'string' },
    },
    positionals: [1, 1],
    run: edit,
  },
  'test-send': {
    usage: 'test-send <id> [--to <email>]',
    about: 'Sends the email, marked [Test], to the approvers and TEST_EMAILS only (or to one of them with --to).',
    options: { to: { type: 'string' } },
    positionals: [1, 1],
    run: testSend,
  },
  'request-approval': {
    usage: 'request-approval <id>',
    about: 'Emails the approvers a preview and a link to the approval page.',
    positionals: [1, 1],
    run: askApproval,
  },
  approve: {
    usage: 'approve <id> --by <approver email> [--hash <fingerprint>] [--note <text>]',
    about:
      'Without --hash: shows the email, who gets it and when, and its fingerprint, and approves nothing. With --hash: approves the campaign only if its text still has that fingerprint.',
    options: { by: { type: 'string' }, hash: { type: 'string' }, note: { type: 'string' } },
    positionals: [1, 1],
    run: approve,
  },
  reject: {
    usage: 'reject <id> --by <name or email> --note <why>',
    about: 'Rejects a draft or pending campaign.',
    options: { by: { type: 'string' }, note: { type: 'string' } },
    positionals: [1, 1],
    run: reject,
  },
  pause: {
    usage: 'pause <id> --reason <text>',
    about: 'Pauses an approved or sending campaign and tells the team.',
    options: { reason: { type: 'string' } },
    positionals: [1, 1],
    run: pause,
  },
  resume: {
    usage: 'resume <id> --note <what you checked>',
    about: 'Lets a paused campaign continue at the next send tick.',
    options: { note: { type: 'string' } },
    positionals: [1, 1],
    run: resume,
  },
  cancel: {
    usage: 'cancel <id> --note <why>',
    about: 'Cancels a campaign that has not finished. Nothing more is sent for it.',
    options: { note: { type: 'string' } },
    positionals: [1, 1],
    run: cancel,
  },
  'stop-all': {
    usage: 'stop-all --reason <text>',
    about: 'Stops all sending at once, until a person runs resume-all.',
    options: { reason: { type: 'string' } },
    run: stopAll,
  },
  'resume-all': {
    usage: 'resume-all --note <what you checked>',
    about: 'Lets sending run again after stop-all or an automatic stop.',
    options: { note: { type: 'string' } },
    run: resumeAll,
  },
  worker: {
    usage: 'worker [--once]',
    about: 'Runs the send worker every minute (waves, caps, automatic pauses). --once runs one pass and exits.',
    options: { once: { type: 'boolean' } },
    run: worker,
  },
  report: {
    usage: 'report [--send]',
    about: 'Shows the weekly report; --send also emails it to REPORT_EMAILS.',
    options: { send: { type: 'boolean' } },
    run: report,
  },
  status: {
    usage: 'status [<id>]',
    about: 'The sending switch, open and recent campaigns and the audience; or one campaign in detail.',
    positionals: [0, 1],
    run: status,
  },
  serve: {
    usage: 'serve',
    about: 'Runs the app, the web server (approval pages, unsubscribe, clicks, SES webhook, admin) and the scheduler. Needs no .env.',
    run: serve,
  },
  'reset-password': {
    usage: 'reset-password --email <email> [--password-stdin]',
    about: 'Sets a new password for a team member and signs them out everywhere. Without --password-stdin a 16-character password is made and printed once.',
    options: { email: { type: 'string' }, 'password-stdin': { type: 'boolean' } },
    run: resetPassword,
  },
  demo: {
    usage: 'demo [--remove]',
    about: 'Loads believable demo data (nothing is really sent), or removes exactly that data with --remove.',
    options: { remove: { type: 'boolean' } },
    run: demo,
  },
};

function subcommands(group: string): string[] {
  return Object.keys(COMMANDS).filter((k) => k.startsWith(`${group} `));
}

function helpText(): string {
  const rows = Object.values(COMMANDS).map((c) => `  outreach ${c.usage}\n      ${c.about}`);
  return [
    `outreach ${VERSION}: drafts one feature email a week from your website, waits for a person to approve it, then sends it safely.`,
    '',
    'Commands:',
    ...rows,
    '',
    'Settings come from .env in this folder (or the file named by ENV_FILE). Exit codes: 0 done, 1 failed, 2 wrong usage.',
  ].join('\n');
}

// --- init and check ---------------------------------------------------------

async function init(ctx: Ctx): Promise<number> {
  const envPath = resolve(ctx.startDir, process.env.ENV_FILE ?? '.env');
  const shown = display(ctx.startDir, envPath);
  if (!existsSync(envPath)) {
    const template = fileURLToPath(new URL('../.env.example', import.meta.url));
    if (!existsSync(template)) throw new Error(`The settings template ${template} is missing. Reinstall the package.`);
    writeFileSync(envPath, withTokenSecret(readFileSync(template, 'utf8')), { mode: 0o600, flag: 'wx' });
    out(`Created ${shown} from .env.example, with a new random TOKEN_SECRET.`);
  } else if (needsTokenSecret(readFileSync(envPath, 'utf8'))) {
    writeFileSync(envPath, withTokenSecret(readFileSync(envPath, 'utf8')));
    out(`${shown} already exists; filled in its empty TOKEN_SECRET.`);
  } else {
    out(`${shown} already exists; left as it is.`);
  }
  const { cfg } = ctx.app();
  out(`Database ready: ${display(ctx.startDir, cfg.databasePath)}`);
  const featuresFile = display(ctx.startDir, cfg.site.featuresFile);
  if (copyFeaturesExample(cfg.site.featuresFile)) out(`Created ${featuresFile} from the example features file.`);
  out('');
  out('Next:');
  out(`  1. Edit ${shown}: your platform details, MAIL_FROM and APPROVER_EMAILS. LLM_PROVIDER=offline tries it without AI.`);
  out(`  2. Edit ${featuresFile}: list your own features (the ones in it are examples).`);
  out('  3. outreach check');
  out('  4. outreach contacts import <your.csv> --dry-run');
  return 0;
}

/** Copies the features example that ships with the package to `path`, unless a file is already there. */
function copyFeaturesExample(path: string): boolean {
  if (existsSync(path)) return false;
  const example = fileURLToPath(new URL('../config/features.example.yaml', import.meta.url));
  if (!existsSync(example)) return false;
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(example, path, fsConstants.COPYFILE_EXCL);
  return true;
}

const TOKEN_LINE = /^[ \t]*TOKEN_SECRET[ \t]*=.*$/m;

function needsTokenSecret(text: string): boolean {
  const line = TOKEN_LINE.exec(text)?.[0];
  return line === undefined || line.slice(line.indexOf('=') + 1).trim() === '';
}

function withTokenSecret(text: string): string {
  const line = `TOKEN_SECRET=${randomSecret()}`;
  if (!TOKEN_LINE.test(text)) return `${text.replace(/\n*$/, '\n')}${line}\n`;
  return text.replace(TOKEN_LINE, (current) => (needsTokenSecret(current) ? line : current));
}

type Level = 'ok' | 'warn' | 'FAIL' | 'note';
interface CheckLine {
  level: Level;
  text: string;
}

async function check(ctx: Ctx): Promise<number> {
  const cfg = loadSettings();
  out('Settings (secrets are never shown):');
  const settings = Object.entries(describeConfig(cfg));
  const width = Math.max(...settings.map(([k]) => k.length));
  for (const [key, value] of settings) out(`  ${key.padEnd(width)}  ${value}`);
  out('');
  out('Checks:');
  const lines = [...featuresCheck(ctx, cfg), ...mailCheck(cfg), ...(await dnsChecks(cfg)), writerCheck(cfg), ...webCheck(cfg)];
  for (const line of lines) out(`  ${line.level.padEnd(4)}  ${line.text}`);
  const failed = lines.filter((l) => l.level === 'FAIL').length;
  const warned = lines.filter((l) => l.level === 'warn').length;
  out('');
  out(failed > 0 ? `${failed} problem(s) to fix before the agent can run.` : warned > 0 ? `Ready to try out; ${warned} warning(s) to look at before real sending.` : 'All good.');
  return failed > 0 ? 1 : 0;
}

function featuresCheck(ctx: Ctx, cfg: Config): CheckLine[] {
  const file = display(ctx.startDir, cfg.site.featuresFile);
  if (!existsSync(cfg.site.featuresFile)) {
    return [{ level: 'FAIL', text: `Features file ${file} not found. Copy config/features.example.yaml there and list your features.` }];
  }
  const { features, problems } = parseFeatures(readFileSync(cfg.site.featuresFile, 'utf8'), cfg);
  if (problems.length > 0) {
    return [
      { level: 'FAIL', text: `Features file ${file} has ${problems.length} problem(s):` },
      ...problems.map((p) => ({ level: 'note' as const, text: `  - ${p}` })),
    ];
  }
  const live = features.filter((f) => f.status === 'live').length;
  return [{ level: live > 0 ? 'ok' : 'warn', text: `Features file ${file}: ${features.length} feature(s), ${live} live.` }];
}

function mailCheck(cfg: Config): CheckLine[] {
  if (cfg.mail.transport === 'file') {
    return [{ level: 'ok', text: `Mail is written as .eml files to ${cfg.mail.outboxDir}; nothing is really sent (MAIL_TRANSPORT=file).` }];
  }
  const lines: CheckLine[] = [{ level: 'ok', text: `Mail is sent through SMTP at ${smtpHost(cfg.mail.smtpUrl)}.` }];
  if (!cfg.mail.sesConfigurationSet) {
    lines.push({ level: 'warn', text: 'SES_CONFIGURATION_SET is empty: SES will not report bounces and complaints to /webhooks/ses.' });
  }
  if (!cfg.mail.sesSnsTopicArn) {
    lines.push({ level: 'warn', text: 'SES_SNS_TOPIC_ARN is empty: the webhook refuses every message, so bounces and complaints are not recorded.' });
  }
  return lines;
}

/** Host and port of the SMTP address, without the user name or password. */
function smtpHost(url: string | null): string {
  try {
    const parsed = new URL(url ?? '');
    return `${parsed.hostname}:${parsed.port || (parsed.protocol === 'smtps:' ? '465' : '587')}`;
  } catch {
    return '(unreadable SMTP_URL)';
  }
}

async function dnsChecks(cfg: Config): Promise<CheckLine[]> {
  const domain = mailFromDomain(cfg);
  if (!domain) return [{ level: 'FAIL', text: 'MAIL_FROM has no domain to check.' }];
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  return [
    await spfCheck(resolver, domain),
    await dmarcCheck(resolver, domain),
    { level: 'note', text: `DKIM is not checked here (it needs the selector). In SES, Easy DKIM must show "Successful" for ${domain}.` },
  ];
}

async function spfCheck(resolver: Resolver, domain: string): Promise<CheckLine> {
  const records = await txtRecords(resolver, domain);
  if (records === null) return { level: 'warn', text: `SPF: could not look up ${domain} (no network or DNS trouble). Try again later.` };
  const spf = records.filter((r) => /^v=spf1(\s|$)/i.test(r));
  if (spf.length === 0) {
    return { level: 'warn', text: `SPF: no SPF record on ${domain}. Publish the one your sending service gives you (docs/SETUP.md).` };
  }
  if (spf.length > 1) return { level: 'FAIL', text: `SPF: ${domain} has ${spf.length} SPF records; receivers treat that as an error. Merge them into one.` };
  return { level: 'ok', text: `SPF on ${domain}: ${spf[0]}` };
}

/** DMARC on the domain, or on a parent domain (which covers its subdomains). */
async function dmarcCheck(resolver: Resolver, domain: string): Promise<CheckLine> {
  const labels = domain.split('.');
  for (let i = 0; labels.length - i >= 2; i += 1) {
    const name = `_dmarc.${labels.slice(i).join('.')}`;
    const records = await txtRecords(resolver, name);
    if (records === null) return { level: 'warn', text: `DMARC: could not look up ${name} (no network or DNS trouble). Try again later.` };
    const dmarc = records.find((r) => /^v=DMARC1(\s|;|$)/i.test(r));
    if (!dmarc) continue;
    const policy = /(?:^|;)\s*p=([a-z]+)/i.exec(dmarc)?.[1]?.toLowerCase() ?? '?';
    const advice = policy === 'none' ? ' (monitoring only; move to quarantine after a few clean weeks)' : '';
    return { level: 'ok', text: `DMARC at ${name}: p=${policy}${advice}` };
  }
  return {
    level: 'warn',
    text: `DMARC: no record at _dmarc.${domain} or its parent domains. Gmail and Yahoo require one for bulk mail; start with "v=DMARC1; p=none; rua=mailto:<you>".`,
  };
}

/** TXT records joined from their chunks; [] when there are none; null when DNS could not answer. */
async function txtRecords(resolver: Resolver, name: string): Promise<string[] | null> {
  try {
    return (await resolver.resolveTxt(name)).map((chunks) => chunks.join(''));
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? err.code : undefined;
    return code === 'ENODATA' || code === 'ENOTFOUND' ? [] : null;
  }
}

function writerCheck(cfg: Config): CheckLine {
  if (cfg.llm.provider === 'offline') return { level: 'note', text: 'Writer: the offline template (LLM_PROVIDER=offline); no AI is used.' };
  if (process.env.ANTHROPIC_API_KEY?.trim()) return { level: 'ok', text: `Writer: Claude (${cfg.llm.model}); ANTHROPIC_API_KEY is set.` };
  return {
    level: 'note',
    text: `Writer: Claude (${cfg.llm.model}). ANTHROPIC_API_KEY is not set, so run "ant auth login" once; without credentials a draft stops with a clear message.`,
  };
}

function webCheck(cfg: Config): CheckLine[] {
  const lines: CheckLine[] = [];
  const base = new URL(cfg.web.publicBaseUrl);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !local) {
    lines.push({ level: 'warn', text: 'PUBLIC_BASE_URL should use https: unsubscribe and approval links in emails point there.' });
  } else if (local) {
    lines.push({ level: 'note', text: `PUBLIC_BASE_URL is ${cfg.web.publicBaseUrl}: fine for trying it out, but readers cannot reach it.` });
  }
  if (!cfg.web.adminPassword) lines.push({ level: 'note', text: 'The admin page is off (ADMIN_PASSWORD is empty).' });
  return lines;
}

// --- contacts and the "do not email" list --------------------------------------

async function contactsImport(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  const segment = optionalText(ctx, 'segment');
  if (segment !== undefined && !cfg.segments.some((s) => s.id === segment)) {
    throw new UsageError(`"${segment}" is not a segment. Use one of: ${cfg.segments.map((s) => s.id).join(', ')}.`);
  }
  const file = resolve(ctx.startDir, ctx.args[0] ?? '');
  if (!existsSync(file)) throw new Error(`File not found: ${display(ctx.startDir, file)}`);
  const dryRun = ctx.values['dry-run'] === true;
  const result = importContacts(store, readFileSync(file, 'utf8'), cfg, {
    actor: personActor(),
    dryRun,
    ...(segment !== undefined ? { defaultSegment: segment } : {}),
  });
  out(dryRun ? 'Dry run: nothing was saved.' : 'Imported.');
  out(`  Rows read:                                ${result.rows}`);
  out(`  Track A (consent on record, can be sent): ${result.trackA}`);
  out(`  Track B (kept, never emailed):            ${result.trackB}`);
  out(`  New contacts:                             ${result.created}`);
  out(`  Updated contacts:                         ${result.updated}`);
  out(`  Consent kept withdrawn (in Track B):      ${result.keptWithdrawn}`);
  out(`  On the "do not email" list, not imported: ${result.suppressed}`);
  if (result.invalid.length > 0) {
    out(`  Rows skipped:                             ${result.invalid.length}`);
    for (const row of result.invalid.slice(0, 50)) out(`    line ${row.line}: ${row.problem}`);
    if (result.invalid.length > 50) out(`    ... and ${result.invalid.length - 50} more`);
  }
  return 0;
}

async function contactsStats(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  printAudience(cfg, store);
  return 0;
}

function printAudience(cfg: Config, store: Store): void {
  const rows = store.audienceSummary();
  out('Audience:');
  if (rows.length === 0) out('  No contacts yet. Import some with "outreach contacts import <file.csv>".');
  for (const r of rows) {
    out(
      `  ${segmentLabel(cfg, r.segment)} (${r.segment}): ${r.total} contact(s); ${r.sendable} can be emailed; consent: ${r.granted} given, ${r.withdrawn} withdrawn, ${r.none} none; ${r.suppressed} on the "do not email" list`,
    );
  }
  const counts = store.suppressionCounts();
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const parts = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([reason, n]) => `${reason.replace(/_/g, ' ')} ${n}`);
  out(`"Do not email" list: ${total}${parts.length > 0 ? ` (${parts.join(', ')})` : ''}`);
}

async function contactsErase(ctx: Ctx): Promise<number> {
  const email = emailArg(ctx);
  if (ctx.values.yes !== true) throw new UsageError('Erasing cannot be undone. Add --yes to confirm.');
  const { store } = ctx.app();
  const found = store.eraseContact(email, personActor());
  out(
    found
      ? 'Erased: the contact and consent records are deleted. The address stays on the "do not email" list as a one-way hash, so it is never emailed again.'
      : 'No contact had that address. It is on the "do not email" list (as a one-way hash), so it will never be emailed.',
  );
  return 0;
}

async function suppress(ctx: Ctx): Promise<number> {
  const email = emailArg(ctx);
  const reason = optionalText(ctx, 'reason') ?? 'manual';
  if (reason !== 'manual' && reason !== 'remove_me_reply') throw new UsageError('--reason must be manual or remove_me_reply.');
  const note = optionalText(ctx, 'note') ?? null;
  const { store } = ctx.app();
  const actor = personActor();
  const added = store.suppress({ email }, reason satisfies SuppressionReason, note, 'cli');
  store.audit(actor, 'suppression.add', null, { emailHash: emailHash(email).slice(0, 16), reason, note, added });
  out(added ? `Added to the "do not email" list (${reason.replace(/_/g, ' ')}).` : 'That address was already on the "do not email" list.');
  return 0;
}

async function unsuppress(ctx: Ctx): Promise<number> {
  const email = emailArg(ctx);
  const note = requiredText(ctx, 'note', 'Say why it is removed, with --note.');
  const { store } = ctx.app();
  const removed = store.unsuppress(email);
  store.audit(personActor(), 'suppression.remove', null, { emailHash: emailHash(email).slice(0, 16), note, removed });
  out(
    removed
      ? 'Removed from the "do not email" list. If they had unsubscribed, their consent stays withdrawn: they are emailed again only after they opt in again.'
      : 'That address was not on the "do not email" list.',
  );
  return 0;
}

// --- features -----------------------------------------------------------------

async function featuresList(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  // Features live in the database (edited in the app); features.yaml is imported once if present.
  const features = featuresFromStore(store, cfg);
  const problems: string[] = [];
  const history = store.lastFeatured();
  const tz = cfg.schedule.timezone;
  out('Features:');
  if (features.length === 0) out('  (none)');
  for (const f of features) {
    const cleared = eligibleImages(f).length;
    out(`  ${f.id}  [${f.status}]  priority ${f.priority}  for ${f.audience.join(', ')}  images ${cleared}/${f.images.length} cleared`);
    out(`      ${f.name}: ${f.url}`);
    const sent = history.filter((h) => h.featureId === f.id).map((h) => `${h.segment} ${formatLocal(new Date(h.at), tz)}`);
    out(`      last sent: ${sent.length > 0 ? sent.join('; ') : 'never'}`);
  }
  if (problems.length > 0) {
    out('');
    out(`Problems (${problems.length}); the agent will not run until they are fixed:`);
    for (const p of problems) out(`  - ${p}`);
    return 1;
  }
  const pick = pickNext(features, history, cfg.segments, {
    now: new Date(),
    repeatGapWeeks: cfg.rules.repeatGapWeeks,
    lastSegment: store.lastSegment(),
  });
  out('');
  out(pick ? `Next pick: ${pick.feature.id} for ${segmentLabel(cfg, pick.segment)}. ${pick.reason}` : 'Next pick: none (no live feature is due).');
  return 0;
}

async function featuresDiscover(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  const found = await discoverFromSitemap(cfg, featuresFromStore(store, cfg));
  if (found.length === 0) {
    out('No new pages: every page in the sitemap is already a feature, or the sitemap lists none on allowed hosts.');
    return 0;
  }
  out(`${found.length} page(s) in the sitemap that no feature uses yet:`);
  for (const page of found) out(`  ${page.url}${page.title ? `  (${page.title})` : ''}`);
  out('');
  out('To email about one, add it as a feature in the app (Features, then "Find features on my website").');
  return 0;
}

// --- drafting and editing -----------------------------------------------------------

async function draft(ctx: Ctx): Promise<number> {
  const app = ctx.app();
  const featureId = optionalText(ctx, 'feature');
  const segment = optionalText(ctx, 'segment');
  const result = await draftCampaign(app, {
    kind: 'manual',
    actor: personActor(),
    requestApproval: ctx.values['no-approval'] !== true,
    ...(featureId !== undefined ? { featureId } : {}),
    ...(segment !== undefined ? { segment } : {}),
  });
  printDraftResult(app.cfg, result);
  return result.outcome === 'failed' ? 1 : 0;
}

function printDraftResult(cfg: Config, result: DraftResult): void {
  out(`Run #${result.runId}: ${result.outcome.replace(/_/g, ' ')}`);
  out(result.message);
  const c = result.campaign;
  if (!c) return;
  out('');
  out(`Campaign #${c.id}: "${c.subject}" (QA ${c.qa.verdict})`);
  out(`  See it:  outreach show ${c.id}`);
  if (c.status === 'blocked') out(`  Fix it:  outreach edit ${c.id} --subject "..." (or --paragraph1/2/3, --link-text)`);
  if (c.status === 'draft') out(`  Ask:     outreach request-approval ${c.id}`);
  if (c.status === 'pending_approval') outboxHint(cfg);
}

function outboxHint(cfg: Config): void {
  if (cfg.mail.transport !== 'file') return;
  out(`  Mail goes to files: open the newest .eml in ${cfg.mail.outboxDir} to find the approval link (it needs "outreach serve" running).`);
}

async function show(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  const campaign = campaignArg(ctx, store);
  printCampaign(cfg, campaign);
  const htmlFile = optionalText(ctx, 'html');
  if (htmlFile !== undefined) {
    const path = resolve(ctx.startDir, htmlFile);
    const rendered = renderEmail({ ...campaign, campaignId: campaign.id }, cfg, sampleRecipient(), previewLinks(cfg, campaign, campaign.linkUrl));
    writeFileSync(path, rendered.html);
    out('');
    out(`Wrote the email (as the sample reader "Priya" sees it) to ${display(ctx.startDir, path)}.`);
  }
  return 0;
}

async function edit(ctx: Ctx): Promise<number> {
  const app = ctx.app();
  const campaign = campaignArg(ctx, app.store);
  const edits: DraftEdits = {};
  const text = (name: string): string | undefined => optionalText(ctx, name, true);
  const subject = text('subject');
  const preheader = text('preheader');
  const linkText = text('link-text');
  if (subject !== undefined) edits.subject = subject;
  if (preheader !== undefined) edits.preheader = preheader;
  if (linkText !== undefined) edits.linkText = linkText;
  const paragraphs = [...campaign.paragraphs];
  let changed = false;
  for (const n of [1, 2, 3]) {
    const value = text(`paragraph${n}`);
    if (value === undefined) continue;
    while (paragraphs.length < n) paragraphs.push('');
    paragraphs[n - 1] = value;
    changed = true;
  }
  if (changed) edits.paragraphs = paragraphs;
  const image = text('image');
  if (image !== undefined) edits.imageId = image.toLowerCase() === 'none' ? null : image;
  const imageAlt = text('image-alt');
  if (imageAlt !== undefined) edits.imageAlt = imageAlt;
  if (Object.keys(edits).length === 0) throw new UsageError('Give at least one thing to change.');

  const updated = await reviseDraft(app, campaign.id, edits, personActor());
  out(`Campaign #${updated.id} is now ${updated.status} (QA ${updated.qa.verdict}).`);
  printIssues(updated);
  if (updated.status === 'draft') out(`Next: outreach request-approval ${updated.id}`);
  return 0;
}

async function testSend(ctx: Ctx): Promise<number> {
  const { cfg, store, transport } = ctx.app();
  const campaign = campaignArg(ctx, store);
  const wanted = optionalText(ctx, 'to');
  const allowed = cfg.people.testRecipients;
  let targets = allowed;
  if (wanted !== undefined) {
    const to = normalizeEmail(wanted);
    if (!allowed.includes(to)) throw new UsageError('--to must be one of the approvers or an address in TEST_EMAILS.');
    targets = [to];
  }
  let sent = 0;
  for (const to of targets) {
    const rendered = renderEmail(
      { ...campaign, campaignId: campaign.id },
      cfg,
      { ...sampleRecipient(), email: to },
      previewLinks(cfg, campaign, campaign.linkUrl),
    );
    await transport.send({
      from: cfg.mail.from,
      to,
      replyTo: cfg.mail.replyTo,
      subject: `[Test] ${rendered.subject}`,
      html: rendered.html,
      text: rendered.text,
      headers: rendered.headers,
    });
    sent += 1;
  }
  store.audit(personActor(), 'campaign.test_send', campaign.id, { count: sent });
  out(`Sent ${sent} test email(s), marked [Test]. Their unsubscribe link only shows a preview page.`);
  if (cfg.mail.transport === 'file') out(`Mail goes to files: see ${cfg.mail.outboxDir}.`);
  return 0;
}

async function askApproval(ctx: Ctx): Promise<number> {
  const { cfg, store, transport } = ctx.app();
  const campaign = campaignArg(ctx, store);
  const result = await requestApproval({ store, cfg, transport }, campaign.id, personActor());
  out(`Approval emails sent to ${result.sentTo.length} of ${cfg.people.approvers.length} approver(s).`);
  out(`The request expires ${formatLocal(new Date(result.expiresAt), cfg.schedule.timezone)}. ${result.recipients} people could receive it right now.`);
  outboxHint(cfg);
  return result.sentTo.length > 0 ? 0 : 1;
}

// --- decisions ------------------------------------------------------------------------

async function approve(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  const campaign = campaignArg(ctx, store);
  const by = normalizeEmail(requiredText(ctx, 'by', 'Say who approves, with --by <approver email>.'));
  if (!cfg.people.approvers.includes(by)) throw new UsageError('--by must be one of the addresses in APPROVER_EMAILS.');
  const note = optionalText(ctx, 'note');
  const hash = optionalText(ctx, 'hash');
  if (hash === undefined) {
    // Show first: an approval covers only the text the approver has read.
    out(approvalSummary({ store, cfg }, campaign));
    out('');
    out('Nothing was approved. To approve exactly this text, run:');
    out(`  outreach approve ${campaign.id} --by ${by} --hash ${fingerprintOf(campaign)}`);
    return 1;
  }
  if (!/^[0-9a-f]{16,64}$/i.test(hash)) {
    throw new UsageError('--hash must be the 16-character fingerprint that "outreach approve" or "outreach show" printed.');
  }
  let result: ReturnType<typeof approveCampaign>;
  try {
    result = approveCampaign({ store, cfg }, campaign.id, by, { expectedHash: hash, ...(note !== undefined ? { note } : {}) });
  } catch (err) {
    if (!(err instanceof ApprovalError) || err.code !== 'changed') throw err;
    throw new ApprovalError(
      'changed',
      `Campaign #${campaign.id} no longer has the fingerprint ${hash}: the email changed, or the fingerprint is mistyped. Nothing was approved. Run "outreach approve ${campaign.id} --by ${by}" to read the current text.`,
    );
  }
  const start = formatLocal(new Date(result.sendAt), cfg.schedule.timezone);
  out(`Approved. ${result.recipients} recipient(s) are locked. Sending starts ${start} with ${result.wave1} in wave 1; the rest follow after the ${cfg.rules.waveGapMinutes}-minute check, within the daily limits.`);
  out('The send worker ("outreach serve" or "outreach worker") sends them.');
  return 0;
}

async function reject(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  const campaign = campaignArg(ctx, store);
  const by = requiredText(ctx, 'by', 'Say who rejects, with --by.');
  const note = requiredText(ctx, 'note', 'Say why, with --note.');
  rejectCampaign({ store, cfg }, campaign.id, by, note);
  out(`Campaign #${campaign.id} is rejected. Nothing will be sent for it.`);
  return 0;
}

async function pause(ctx: Ctx): Promise<number> {
  const { cfg, store, transport } = ctx.app();
  const campaign = campaignArg(ctx, store);
  const reason = requiredText(ctx, 'reason', 'Say why, with --reason.');
  const paused = await pauseCampaign({ store, cfg, transport }, campaign.id, reason, personActor());
  if (!paused) {
    errOut(`Campaign #${campaign.id} is ${store.requireCampaign(campaign.id).status}; only an approved or sending campaign can be paused.`);
    return 1;
  }
  out(`Campaign #${campaign.id} is paused and the team was told. Resume it with: outreach resume ${campaign.id} --note "..."`);
  return 0;
}

async function resume(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  const campaign = campaignArg(ctx, store);
  const note = requiredText(ctx, 'note', 'Say what you checked, with --note.');
  if (!resumeCampaign({ store, cfg }, campaign.id, note, personActor())) {
    errOut(`Campaign #${campaign.id} is ${store.requireCampaign(campaign.id).status}, not paused.`);
    return 1;
  }
  out(`Campaign #${campaign.id} will continue at the next send tick.`);
  if (store.sendingStopped().stopped) out('All sending is still stopped: run "outreach resume-all --note ..." too.');
  return 0;
}

async function cancel(ctx: Ctx): Promise<number> {
  const { store } = ctx.app();
  const campaign = campaignArg(ctx, store);
  const note = requiredText(ctx, 'note', 'Say why, with --note.');
  cancelCampaign({ store }, campaign.id, personActor(), note);
  out(`Campaign #${campaign.id} is cancelled. Nothing more is sent for it.`);
  return 0;
}

async function stopAll(ctx: Ctx): Promise<number> {
  const reason = requiredText(ctx, 'reason', 'Say why, with --reason.');
  const { store } = ctx.app();
  store.stopAllSending(reason, personActor());
  out('All sending is stopped. Restart it with: outreach resume-all --note "..."');
  return 0;
}

async function resumeAll(ctx: Ctx): Promise<number> {
  const note = requiredText(ctx, 'note', 'Say what you checked, with --note.');
  const { store } = ctx.app();
  if (!store.sendingStopped().stopped) {
    out('Sending was not stopped; nothing changed.');
    return 0;
  }
  store.resumeAllSending(note, personActor());
  out('Sending may run again. Paused campaigns stay paused until someone resumes each one.');
  return 0;
}

// --- sending, reports and status -------------------------------------------------------

async function worker(ctx: Ctx): Promise<number> {
  const app = ctx.app();
  if (ctx.values.once === true) {
    printTick(await runSendTick(app));
    return 0;
  }
  const job = new Cron(SEND_TICK_CRON, { timezone: app.cfg.schedule.timezone, protect: true }, async () => {
    try {
      printTick(await runSendTick(app));
    } catch (err) {
      errOut(`Send tick failed: ${describeFailure(err)}`);
    }
  });
  out('The send worker runs every minute. Press Ctrl+C to stop.');
  await untilSignal();
  job.stop();
  return 0;
}

function printTick(report: TickReport): void {
  for (const line of tickLines(report, new Date().toISOString())) out(line);
}

/** What `outreach worker` prints for one tick: what each campaign sent, then whether sending is stopped. */
export function tickLines(report: TickReport, stamp: string): string[] {
  const lines = report.campaigns.map(
    (c) => `${stamp}  Campaign #${c.id}: sent ${c.sent}, failed ${c.failed}, skipped ${c.skipped}; now ${c.status}${c.note ? ` (${c.note})` : ''}`,
  );
  if (report.stopped) {
    // A stop can take effect part way through a tick, after real sends.
    const what = lines.length > 0 ? 'All sending is now stopped.' : 'All sending is stopped; nothing was sent.';
    lines.push(`${stamp}  ${what} See "outreach status".`);
  } else if (lines.length === 0) {
    lines.push(`${stamp}  Nothing to send now.`);
  }
  return lines;
}

async function report(ctx: Ctx): Promise<number> {
  const { cfg, store, transport } = ctx.app();
  if (ctx.values.send === true) {
    const sent = await sendWeeklyReport({ store, cfg, transport });
    out(sent.text);
    out(`Sent to ${cfg.people.reportTo.length} address(es) in REPORT_EMAILS (or the approvers).`);
    return 0;
  }
  out(buildWeeklyReport(store, cfg, new Date()).text);
  return 0;
}

async function status(ctx: Ctx): Promise<number> {
  const { cfg, store } = ctx.app();
  if (ctx.args.length === 1) {
    const campaign = campaignArg(ctx, store);
    printCampaign(cfg, campaign);
    printSending(cfg, store, campaign);
    return 0;
  }
  const tz = cfg.schedule.timezone;
  const stopped = store.sendingStopped();
  out(
    stopped.stopped
      ? `Sending: STOPPED since ${stopped.at ? formatLocal(new Date(stopped.at), tz) : 'unknown'}: ${stopped.reason ?? ''}`
      : 'Sending: running',
  );
  const open = store.openCampaigns();
  out('');
  out(`Open campaigns: ${open.length === 0 ? 'none' : ''}`);
  for (const c of open) out(`  ${campaignLine(cfg, c)}`);
  const recent = store.listCampaigns({ limit: 10 });
  out('');
  out(`Recent campaigns: ${recent.length === 0 ? 'none yet ("outreach draft" makes one)' : ''}`);
  for (const c of recent) {
    const s = store.campaignStats(c.id);
    const sentPart = s.total > 0 ? `; sent ${s.sent}/${s.total}, hard bounces ${s.hardBounces}, complaints ${s.complaints}, unsubscribes ${s.unsubscribes}, unique clicks ${s.uniqueClicks}` : '';
    out(`  ${campaignLine(cfg, c)}${sentPart}`);
  }
  out('');
  printAudience(cfg, store);
  const nextDraft = nextCronRun(cfg.schedule.draftCron, tz, new Date());
  out('');
  out(`Next weekly draft: ${nextDraft ? formatLocal(nextDraft, tz) : 'not scheduled'} (when "outreach serve" is running).`);
  return 0;
}

function campaignLine(cfg: Config, c: Campaign): string {
  return `#${c.id}  ${c.status.padEnd(16)}  ${c.featureId} -> ${c.segment}  "${c.subject}"  (${formatLocal(new Date(c.createdAt), cfg.schedule.timezone)})`;
}

function printSending(cfg: Config, store: Store, campaign: Campaign): void {
  const s = store.campaignStats(campaign.id);
  out('');
  out('Sending:');
  out(`  Recipients ${s.total}: sent ${s.sent}, queued ${s.queued} (wave 1: ${store.countQueued(campaign.id, 1)}, wave 2: ${store.countQueued(campaign.id, 2)}), failed ${s.failed}, skipped ${s.skipped}`);
  out(`  Hard bounces ${s.hardBounces}, complaints ${s.complaints}, unsubscribes ${s.unsubscribes}, clicks ${s.clicks} (${s.uniqueClicks} people)`);
  const audit = store.auditLog({ campaignId: campaign.id, limit: 10 });
  if (audit.length === 0) return;
  out('');
  out('Latest audit entries:');
  for (const a of audit) out(`  ${formatLocal(new Date(a.createdAt), cfg.schedule.timezone)}  ${a.action}  by ${a.actor}`);
}

async function serve(ctx: Ctx): Promise<number> {
  const { runtime: rt } = ctx.app();
  const server = await startServer(serverDepsFromRuntime(rt));
  const scheduler = startRuntimeScheduler(rt);
  // New updates reach installed apps within seconds, not only on the minute job.
  const push = setInterval(() => void dispatchPushNow(rt).catch(() => undefined), 15_000);
  push.unref();
  const { cfg } = rt;
  const address = `http://${cfg.web.host === '127.0.0.1' || cfg.web.host === '0.0.0.0' ? 'localhost' : cfg.web.host}:${cfg.web.port}`;
  const code = ensureSetupCode(rt.store, rt.dataDir, rt.inMemory);
  if (code) errOut(`Open ${address} to set up. Setup code (only needed from another computer): ${code}`);
  else errOut(`Open ${address} to use the app.`);
  out(`Web server on http://${cfg.web.host}:${cfg.web.port}; links in emails use ${cfg.web.publicBaseUrl}.`);
  out(`Scheduler on (${cfg.schedule.timezone}): weekly draft "${cfg.schedule.draftCron}", report "${cfg.schedule.reportCron}", send tick every minute.`);
  out('Press Ctrl+C to stop.');
  await untilSignal();
  clearInterval(push);
  scheduler.stop();
  await server.close();
  return 0;
}

/** The owner may have no working mail yet, so a forgotten password is reset on the server itself. */
async function resetPassword(ctx: Ctx): Promise<number> {
  const email = optionalText(ctx, 'email');
  if (!email) throw new UsageError('--email is required.');
  const { store } = ctx.app();
  const row = getUserByEmail(store, email);
  if (!row) {
    errOut('There is no team member with that email address.');
    return 1;
  }
  const user = toAuthUser(row);
  const fromStdin = ctx.values['password-stdin'] === true;
  const password = fromStdin ? (await readStdin()).replace(/\r?\n$/, '') : generatePassword();
  const problem = passwordProblem(password, user.email);
  if (problem) throw new UsageError(problem);
  await setPassword(store, user.id, password);
  deleteUserSessions(store, user.id);
  store.audit(personActor(), 'user.password_reset', null, { userId: user.id });
  out(`New password set for ${user.name}. They are signed out everywhere.`);
  if (!fromStdin) out(`Password (shown once): ${password}`);
  return 0;
}

async function demo(ctx: Ctx): Promise<number> {
  const { runtime: rt } = ctx.app();
  if (ctx.values.remove === true) {
    const { removed } = removeDemo(rt, personActor());
    out(`Demo data removed (${removed} rows).`);
    return 0;
  }
  const { rows } = seedDemo(rt, personActor());
  out(`Demo data loaded (${rows} rows). Nothing is really sent: emails become files.`);
  return 0;
}

function readStdin(): Promise<string> {
  return new Promise((resolveText, reject) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      text += chunk;
      if (text.length > 1000) reject(new Error('The password on standard input is too long.'));
    });
    process.stdin.on('end', () => resolveText(text));
    process.stdin.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// Printing a campaign
// ---------------------------------------------------------------------------

function printCampaign(cfg: Config, c: Campaign): void {
  const tz = cfg.schedule.timezone;
  const when = (iso: string | null): string => (iso ? formatLocal(new Date(iso), tz) : '-');
  out(`Campaign #${c.id}: ${c.status}`);
  out(`  Fingerprint: ${fingerprintOf(c)}`);
  out(`  Feature:     ${c.featureId}`);
  out(`  Goes to:     ${segmentLabel(cfg, c.segment)} (${c.segment})`);
  out(`  Written by:  ${c.writer}`);
  out(`  Created:     ${when(c.createdAt)}`);
  if (c.expiresAt) out(`  Expires:     ${when(c.expiresAt)}`);
  if (c.approvedAt) out(`  Approved:    ${when(c.approvedAt)} by ${c.approvedBy ?? 'unknown'}`);
  if (c.sendAt) out(`  Sends from:  ${when(c.sendAt)}`);
  if (c.pausedReason) out(`  Paused:      ${c.pausedReason}`);
  if (c.decisionNote) out(`  Note:        ${c.decisionNote}`);
  out('');
  out(`Subject:    ${c.subject}`);
  out(`Preheader:  ${c.preheader}`);
  c.paragraphs.forEach((p, i) => {
    out('');
    out(`Paragraph ${i + 1}:`);
    out(`  ${p}`);
  });
  out('');
  out(`Link:       ${c.linkText} -> ${c.linkUrl}`);
  out(`Image:      ${c.image ? `${c.image.id} ("${c.image.alt}")` : 'none'}`);
  out('');
  out(`QA: ${c.qa.verdict} (checked ${when(c.qa.checkedAt)})`);
  printIssues(c);
  out('');
  out(`Facts (${c.facts.length}):`);
  for (const f of c.facts) out(`  ${f.id}: ${f.fact}\n      quote: "${f.quote}"`);
  out(`Claim map (${c.claimMap.length}):`);
  for (const l of c.claimMap) out(`  [${l.factIds.join(', ')}] ${l.sentence}`);
}

function printIssues(c: Campaign): void {
  for (const issue of c.qa.checks) out(`  ${issue.level.padEnd(5)} ${issue.code}: ${issue.message}`);
  if (c.qa.ai) {
    out(`  AI review (${c.qa.ai.model}): ${c.qa.ai.verdict}`);
    for (const issue of c.qa.ai.issues) out(`    - ${issue}`);
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function out(text = ''): void {
  process.stdout.write(`${text}\n`);
}

function errOut(text: string): void {
  process.stderr.write(`${text}\n`);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Who ran the command, for the audit log. */
function personActor(): string {
  try {
    const name = userInfo().username.replace(/[^\w .@-]/g, '').slice(0, 60);
    return name ? `cli (${name})` : 'cli';
  } catch {
    return 'cli';
  }
}

function optionalText(ctx: Ctx, name: string, keepEmpty = false): string | undefined {
  const value = ctx.values[name];
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text || keepEmpty ? text : undefined;
}

function requiredText(ctx: Ctx, name: string, problem: string): string {
  const value = optionalText(ctx, name);
  if (value === undefined) throw new UsageError(problem);
  return value;
}

function emailArg(ctx: Ctx): string {
  const email = normalizeEmail(ctx.args[0] ?? '');
  if (!isEmail(email)) throw new UsageError('That is not an email address.');
  return email;
}

function campaignArg(ctx: Ctx, store: Store): Campaign {
  const raw = ctx.args[0] ?? '';
  if (!/^[1-9]\d{0,8}$/.test(raw)) throw new UsageError(`"${raw}" is not a campaign id (a number like 12).`);
  const campaign = store.getCampaign(Number(raw));
  if (!campaign) throw new Error(`Campaign ${raw} does not exist. "outreach status" lists them.`);
  return campaign;
}

function segmentLabel(cfg: Config, id: string): string {
  return cfg.segments.find((s) => s.id === id)?.label ?? id;
}

/** A path relative to where the command was typed, when it is inside that folder. */
function display(startDir: string, path: string): string {
  const rel = relative(startDir, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path;
}

function untilSignal(): Promise<void> {
  return new Promise((resolveSignal) => {
    const done = (): void => {
      process.off('SIGINT', done);
      process.off('SIGTERM', done);
      resolveSignal();
    };
    process.once('SIGINT', done);
    process.once('SIGTERM', done);
  });
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  void runCli(process.argv.slice(2)).then(
    (code) => {
      // Exit once everything printed has been flushed (keep-alive sockets would otherwise hold the process).
      process.stdout.write('', () => process.exit(code));
    },
    (err: unknown) => {
      errOut(describeFailure(err));
      process.exit(1);
    },
  );
}
