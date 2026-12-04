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
