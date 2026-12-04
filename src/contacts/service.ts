/** Contacts for the app and Claude. owner: setup-settings (stubs until then). */
import type { ContactDetail, ContactInput, ContactsPage, ContactsQuery } from '../api/contract.js';
import type { Runtime } from '../runtime.js';

const notReady = (): never => {
  throw new Error('not ready');
};

export function searchContacts(_rt: Runtime, _q: ContactsQuery): ContactsPage {
  return notReady();
}

export function getContactDetail(_rt: Runtime, _id: number): ContactDetail | null {
  return notReady();
}

/** Throws ApiHttpError 409 for an address that is already a contact. */
export function addContact(_rt: Runtime, _input: ContactInput, _actor: string): ContactDetail {
  return notReady();
}

export function markDoNotEmail(_rt: Runtime, _contactId: number, _note: string | null, _actor: string): ContactDetail {
  return notReady();
}
