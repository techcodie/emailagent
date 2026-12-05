/**
 * Ready-made email account settings for the providers small Indian businesses use most, each with
 * short "where do I find this" steps. A preset only fills the form: the person can change any field.
 */
import type { MailPreset, MailPresetId } from '../api/contract.js';

export const MAIL_PRESETS: readonly MailPreset[] = [
  {
    id: 'gmail',
    label: 'Gmail or Google Workspace',
    smtp: { host: 'smtp.gmail.com', port: 465, security: 'tls' },
    imap: { host: 'imap.gmail.com', port: 993, security: 'tls' },
    needsAppPassword: true,
    help: [
      'Google asks for an "app password" here, not your normal password.',
      'App passwords need 2-Step Verification. Turn it on first in your Google Account, under Security.',
      'Then open the app passwords page (link below), type a name such as "Outreach" and press Create.',
      'Copy the 16-letter password Google shows and paste it here. Your user name is your full email address.',
    ],
    warning: null,
    helpUrl: 'https://myaccount.google.com/apppasswords',
  },
  {
    id: 'zoho',
    label: 'Zoho Mail',
    smtp: { host: 'smtp.zoho.in', port: 465, security: 'tls' },
    imap: { host: 'imap.zoho.in', port: 993, security: 'tls' },
    needsAppPassword: false,
    help: [
      'Your user name is your full Zoho email address.',
      'If you use two-factor sign-in, make an "application-specific password" in Zoho Accounts, under Security, and paste it here.',
      'In Zoho Mail settings, under "Mail Accounts", make sure IMAP access is switched on.',
      'If your account was opened on zoho.com rather than zoho.in, change "zoho.in" to "zoho.com" in both server names.',
    ],
    warning: null,
    helpUrl: 'https://accounts.zoho.in/home#security/app_password',
  },
  {
    id: 'microsoft365',
    label: 'Microsoft 365 or Outlook',
    smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' },
    imap: { host: 'outlook.office365.com', port: 993, security: 'tls' },
    needsAppPassword: false,
    help: [
      'Your user name is your full work email address.',
      'Your IT person may need to switch on "Authenticated SMTP" for this mailbox in the Microsoft 365 admin centre.',
      'Use "Send me a test email" below to see whether it works.',
    ],
    warning:
      'Microsoft often blocks password sign-in for apps like this one. If the test fails, ask your IT person to allow it for this mailbox, or use another option such as Zoho Mail or Amazon SES for sending.',
    helpUrl: 'https://learn.microsoft.com/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission',
  },
  {
    id: 'ses',
    label: 'Amazon SES',
    smtp: { host: 'email-smtp.ap-south-1.amazonaws.com', port: 587, security: 'starttls' },
    imap: null,
    needsAppPassword: false,
    help: [
      'In the Amazon SES console, open "SMTP settings" and press "Create SMTP credentials".',
      'Paste the SMTP user name and SMTP password it shows (they are not your Amazon sign-in).',
      'The server name above is for the Mumbai region. If your SES account is in another region, change "ap-south-1".',
      'Amazon SES only sends. For replies, add the mailbox your replies go to (for example Zoho or Gmail) under "Show replies in the app".',
    ],
    warning: null,
    helpUrl: 'https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html',
  },
  {
    id: 'hostinger',
    label: 'Hostinger',
    smtp: { host: 'smtp.hostinger.com', port: 465, security: 'tls' },
    imap: { host: 'imap.hostinger.com', port: 993, security: 'tls' },
    needsAppPassword: false,
    help: [
      'Your user name is your full email address, and the password is the one for that mailbox.',
      'You can find these settings in hPanel, under Emails, then "Connect apps and devices".',
    ],
    warning: null,
    helpUrl: 'https://support.hostinger.com/en/articles/4305847-set-up-hostinger-email-on-your-applications-and-devices',
  },
  {
    id: 'godaddy',
    label: 'GoDaddy',
    smtp: { host: 'smtpout.secureserver.net', port: 465, security: 'tls' },
    imap: { host: 'imap.secureserver.net', port: 993, security: 'tls' },
    needsAppPassword: false,
    help: [
      'Your user name is your full email address, and the password is the one for that mailbox.',
      'If your GoDaddy email is "Microsoft 365 from GoDaddy", choose Microsoft 365 instead.',
    ],
    warning: null,
    helpUrl: 'https://www.godaddy.com/help/server-and-port-settings-for-workspace-email-6949',
  },
  {
    id: 'other',
    label: 'Another provider',
    smtp: null,
    imap: null,
    needsAppPassword: false,
    help: [
      'Your email provider\'s help pages list an "SMTP server" (for sending) and an "IMAP server" (for reading replies).',
      'Port 465 uses "TLS"; port 587 uses "STARTTLS". Port 993 is the usual one for IMAP.',
      'Your user name is usually your full email address.',
      'If you are unsure, your website or IT person can tell you these in a minute.',
    ],
    warning: null,
    helpUrl: null,
  },
];

export function mailPreset(id: MailPresetId | null | undefined): MailPreset | null {
  return MAIL_PRESETS.find((p) => p.id === id) ?? null;
}

/**
 * Gmail and Google Workspace save a copy of sent mail themselves, and SES has no mailbox, so the
 * inbox builder skips the IMAP "Sent" copy for these.
 */
export function savesSentCopyItself(id: MailPresetId | null | undefined): boolean {
  return id === 'gmail' || id === 'ses';
}
