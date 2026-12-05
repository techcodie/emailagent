/** What a mail preset fills in on the email account form, so the owner only sees what he must type. */
import type { MailPresetId } from '../../../src/api/contract.js';

/** Server fields kept under "Advanced settings" when a preset fills them in. */
export const ADVANCED_FIELDS = ['smtp.host', 'smtp.port', 'smtp.username', 'imap.host', 'imap.username', 'imap.password'] as const;

/** Amazon SES and unknown providers sign in with their own user name instead of the email address. */
export function presetNeedsOwnUserName(id: MailPresetId): boolean {
  return id === 'ses' || id === 'other';
}

/** The sending user name to save: what was typed, or the sender address when the provider signs in with it. */
export function smtpUserName(typed: string, fromEmail: string, loginIsAddress: boolean): string {
  const own = typed.trim();
  return own || (loginIsAddress ? fromEmail.trim() : '');
}
