/**
 * The footer of every email names the company, its postal address and a privacy contact. A fresh
 * install starts with made-up values so the app runs before setup; real email must never carry them.
 */
import type { Config } from '../config.js';
import { FIRST_RUN_DEFAULTS } from '../settings/first-run.js';

/** Reserved for examples (RFC 2606): mail to them never reaches anyone. */
const EXAMPLE_DOMAIN = /@(?:[a-z0-9-]+\.)*example\.(?:com|net|org)$/i;

/** Why real email cannot go out with this footer, or null when it can (or the transport is the file one). */
export function footerProblem(cfg: Config): string | null {
  if (cfg.mail.transport === 'file') return null;
  const p = cfg.platform;
  if (EXAMPLE_DOMAIN.test(p.privacyEmail.trim())) {
    return `The privacy email in the footer is a made-up address (${p.privacyEmail}). Put your real one in Settings, Company, then resume.`;
  }
  if (p.postalAddress === FIRST_RUN_DEFAULTS.POSTAL_ADDRESS) return 'The postal address in the footer is not set yet. Add it in Settings, Company, then resume.';
  if (p.legalName === FIRST_RUN_DEFAULTS.COMPANY_LEGAL_NAME) return 'The legal name in the footer is not set yet. Add it in Settings, Company, then resume.';
  return null;
}
