import { describe, expect, it } from 'vitest';
import { autoReplyKind, isUnsubscribeRequest, needsReplyFor, ruleLabel, templateAnswer } from '../src/inbox/rules.js';

describe('offline rules', () => {
  it.each([
    ['Sounds good, tell me more', 'interested'],
    ['Could we schedule a call on Friday', 'wants_call'],
    ['Not interested, thanks', 'not_interested'],
    ['No thanks, not for us', 'not_interested'],
    ['Does it have silk?', 'question'],
    ['Received.', 'other'],
    ['Please remove me from this list', 'unsubscribe_request'],
  ])('labels "%s" as %s', (text, label) => {
    expect(ruleLabel(text)).toBe(label);
  });

  it.each(['unsubscribe', 'Remove me please', 'take me off your list', 'stop emailing me', 'opt-out', 'Please don’t email me again', 'do not contact me'])(
    'treats "%s" as a request to stop',
    (text) => {
      expect(isUnsubscribeRequest(text)).toBe(true);
    },
  );

  it('does not treat ordinary words as a request to stop', () => {
    expect(isUnsubscribeRequest('Please stop by our studio next week')).toBe(false);
    expect(isUnsubscribeRequest("Please don't unsubscribe me, I love these emails")).toBe(false);
    expect(isUnsubscribeRequest('I do not want to unsubscribe.')).toBe(false);
    expect(isUnsubscribeRequest('Please remove me from the CC, Raj handles this now.')).toBe(false);
    expect(isUnsubscribeRequest('Please remove me from your list')).toBe(true);
  });

  it('spots automatic replies from headers and subjects', () => {
    expect(autoReplyKind({ 'auto-submitted': 'auto-replied' }, 'Re: hi')).toBe('auto_reply_or_bounce');
    expect(autoReplyKind({ 'auto-submitted': 'no' }, 'Re: hi')).toBeNull();
    expect(autoReplyKind({ 'x-autoreply': 'yes' }, 'Re: hi')).toBe('auto_reply_or_bounce');
    expect(autoReplyKind({ precedence: 'bulk' }, 'Re: hi')).toBe('auto_reply_or_bounce');
    expect(autoReplyKind({}, 'Out of office: back on Monday')).toBe('out_of_office');
    expect(autoReplyKind({}, 'Automatic reply: Find any fabric')).toBe('out_of_office');
    expect(autoReplyKind({}, 'Re: Find any fabric')).toBeNull();
  });

  it('has a safe template for labels that need an answer', () => {
    expect(templateAnswer('interested')).toMatch(/short call/);
    expect(templateAnswer('question')).toMatch(/check and come back/);
    expect(templateAnswer('unsubscribe_request')).toBe('');
    expect(needsReplyFor('not_interested')).toBe(false);
    expect(needsReplyFor('question')).toBe(true);
  });
});
