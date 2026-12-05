import { describe, expect, it } from 'vitest';
import { footerProblem } from '../src/send/footer-check.js';
import { testConfig } from './helpers/config.js';

const smtp = { MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtps://user:made-up-password@smtp.example.com:465' };

describe('the footer before real sending', () => {
  it('refuses a made-up privacy email, address or legal name when sending for real', () => {
    expect(footerProblem(testConfig({ ...smtp, PRIVACY_EMAIL: 'privacy@example.com' }))).toMatch(/privacy email .* made-up/);
    expect(footerProblem(testConfig({ ...smtp, PRIVACY_EMAIL: 'privacy@rangmanch.in', POSTAL_ADDRESS: 'Address not set yet' }))).toMatch(/postal address/);
    expect(footerProblem(testConfig({ ...smtp, PRIVACY_EMAIL: 'privacy@rangmanch.in', COMPANY_LEGAL_NAME: 'Your company' }))).toMatch(/legal name/);
    expect(footerProblem(testConfig({ ...smtp, PRIVACY_EMAIL: 'privacy@rangmanch.in' }))).toBeNull();
  });

  it('lets the file transport (demo and trying out) use the placeholders', () => {
    expect(footerProblem(testConfig({ PRIVACY_EMAIL: 'privacy@example.com' }))).toBeNull();
  });
});
