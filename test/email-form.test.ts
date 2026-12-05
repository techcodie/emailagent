import { describe, expect, it } from 'vitest';
import { ADVANCED_FIELDS, presetNeedsOwnUserName, smtpUserName } from '../ui/pages/settings/email-form.js';

describe('email account form with a preset', () => {
  it('signs in with the sender address unless the provider has its own user name', () => {
    expect(presetNeedsOwnUserName('gmail')).toBe(false);
    expect(presetNeedsOwnUserName('zoho')).toBe(false);
    expect(presetNeedsOwnUserName('ses')).toBe(true);
    expect(presetNeedsOwnUserName('other')).toBe(true);
  });

  it('uses the typed user name first, then the sender address when the preset signs in with it', () => {
    expect(smtpUserName('', ' hello@shop.in ', true)).toBe('hello@shop.in');
    expect(smtpUserName(' sales@shop.in ', 'hello@shop.in', true)).toBe('sales@shop.in');
    expect(smtpUserName('', 'hello@shop.in', false)).toBe('');
  });

  it('a problem in a hidden server field opens Advanced settings', () => {
    expect(ADVANCED_FIELDS).toContain('smtp.host');
    expect(ADVANCED_FIELDS).toContain('imap.host');
    expect(ADVANCED_FIELDS).not.toContain('smtp.password');
  });
});
