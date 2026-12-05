import { describe, expect, it } from 'vitest';
import { CLEAN_MAX, cleanIncomingText } from '../src/inbox/clean.js';

describe('cleaning a reply before Claude reads it', () => {
  it('removes the name, addresses and phone numbers', () => {
    const out = cleanIncomingText('Hi, this is Meera Nair. Write to meera.nair@example.net or call +91 98200 12345. Meera', ['Meera Nair']);
    expect(out).not.toMatch(/Meera|Nair|example\.net|98200/);
    expect(out).toContain('[name]');
    expect(out).toContain('[email]');
    expect(out).toContain('[phone]');
  });

  it('drops quoted history and the signature', () => {
    const text = [
      'Yes please, send details.',
      '',
      '-- ',
      'Meera | Studio Lead',
      '',
      'On Mon, 7 Dec 2026 at 10:00, Example Platform <hello@mail.example.com> wrote:',
      '> Our fabric library now has 1,200 swatches.',
    ].join('\n');
    expect(cleanIncomingText(text, [])).toBe('Yes please, send details.');
  });

  it('stops at an Outlook style header block and skips quoted lines', () => {
    const text = ['Sounds good.', '> quoted line', 'From: Example Platform', 'Sent: Monday', 'Old text'].join('\n');
    expect(cleanIncomingText(text, [])).toBe('Sounds good.');
    expect(cleanIncomingText(['Thanks', '-----Original Message-----', 'old'].join('\n'), [])).toBe('Thanks');
  });

  it('keeps short numbers and limits the length', () => {
    expect(cleanIncomingText('We need 25 costumes by the 3rd week.', [])).toContain('25 costumes');
    expect(cleanIncomingText('x'.repeat(5000), []).length).toBeLessThanOrEqual(CLEAN_MAX + 1);
  });
});

describe('cutting our own email out of a reply', () => {
  const footer = 'Unsubscribe with one click: https://agent.example.com/u/abcdefghijklmnopqrstuvwxyz.0123456789';
  const ours = 'Hi Meera,\n\nOur fabric library now has 1,200 swatches.\n\nSearch by colour or weave.';

  it('cuts a Zoho style header and our footer, even when the quote has no ">"', () => {
    const zoho = `Sounds good, tell me more.\n\n---- On Tue, 09 Dec 2026 10:00:00 +0530 Rangmanch Costumes wrote ----\n\nOur fabric library now has 1,200 swatches.\n${footer}`;
    expect(cleanIncomingText(zoho)).toBe('Sounds good, tell me more.');
  });

  it('cuts an "On ... wrote:" header wrapped over two lines', () => {
    const wrapped = `Sounds good, tell me more.\n\nOn Tue, 9 Dec 2026 at 10:00, Rangmanch Costumes\n<hello@mail.example.com> wrote:\n\nOur fabric library now has 1,200 swatches.\n${footer}`;
    expect(cleanIncomingText(wrapped)).toBe('Sounds good, tell me more.');
  });

  it('cuts at our footer or at a line of our email when no header is left', () => {
    expect(cleanIncomingText(`Yes please.\n${footer}`)).toBe('Yes please.');
    expect(cleanIncomingText('Yes please.\nOur fabric library now has 1,200 swatches.\nmore quoted text', [], [ours])).toBe('Yes please.');
  });
});
