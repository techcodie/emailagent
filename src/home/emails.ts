/** The weekly emails list, detail and numbers. owner: home-emails (stubs until then). */
import type { EmailDetail, EmailNumbers, EmailsPage, EmailsQuery } from '../api/contract.js';
import type { AuthUser } from '../auth/types.js';
import type { Runtime } from '../runtime.js';

const notReady = (): never => {
  throw new Error('not ready');
};

export function listEmails(_rt: Runtime, _q: EmailsQuery): EmailsPage {
  return notReady();
}

export function getEmailDetail(_rt: Runtime, _id: number, _user: AuthUser): EmailDetail | null {
  return notReady();
}

export function emailNumbers(_rt: Runtime, _campaignId: number): EmailNumbers {
  return notReady();
}

export function lastDaysNumbers(_rt: Runtime, _days: number): EmailNumbers {
  return notReady();
}
