/**
 * The suggested answer in an editor, with the greeting and sign-off the server adds shown around it.
 * Nothing is sent until a person presses Send.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ThreadDetail } from '../../../src/api/contract.js';
import { Banner, Button, ConfirmDialog, Icon, TextArea, useToast } from '../../components/index.js';
import { api, errorMessage } from '../../lib/api.js';
import { useIsDesktop } from '../../lib/hooks.js';

export function ReplyEditor(props: { detail: ThreadDetail; onChange: (d: ThreadDetail) => void; focusKey: number; next?: { href: string; name: string } | null }) {
  const { detail } = props;
  const toast = useToast();
  const isDesktop = useIsDesktop();
  const [text, setText] = useState(detail.suggestion?.text ?? '');
  const [sending, setSending] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [confirmSend, setConfirmSend] = useState(false);
  /** After Send, a calm confirmation replaces the empty editor until the person wants to write again. */
  const [sentTo, setSentTo] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const threadId = detail.thread.id;

  // A new thread or a new suggestion replaces the text; the person's own edits stay otherwise.
  useEffect(() => setText(detail.suggestion?.text ?? ''), [threadId, detail.suggestion?.updatedAt]);
  useEffect(() => setSentTo(null), [threadId]);
  useEffect(() => {
    if (props.focusKey > 0) wrap.current?.querySelector('textarea')?.focus();
  }, [props.focusKey]);

  const send = async () => {
    setSending(true);
    try {
      const next = await api('POST /api/inbox/threads/:id/send', { params: { id: String(threadId) }, body: { text } });
      props.onChange(next);
      setSentTo(detail.thread.contactName ?? 'the contact');
      toast.good(`Reply sent to ${detail.thread.contactName ?? 'the contact'}.`);
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  const suggest = async () => {
    setSuggesting(true);
    try {
      const next = await api('POST /api/inbox/threads/:id/suggest', { params: { id: String(threadId) } });
      props.onChange(next);
      setText(next.suggestion?.text ?? '');
      toast.show('A fresh answer is ready to check.');
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setSuggesting(false);
    }
  };

  const saveDraft = async () => {
    if (text === (detail.suggestion?.text ?? '')) return;
    try {
      props.onChange(await api('PUT /api/inbox/threads/:id/draft', { params: { id: String(threadId) }, body: { text } }));
    } catch {
      // Saving the draft is a convenience; the text stays in the editor either way.
    }
  };

  if (!detail.canSend) {
    return (
      <Banner tone="attention" icon="ban" inline>
        {detail.cannotSendReason ?? 'A reply cannot be sent in this conversation.'}
      </Banner>
    );
  }

  if (sentTo) {
    return (
      <section class="reply reply-sent" aria-live="polite">
        <Icon name="check-circle" />
        <div class="grow">
          <h2>Reply sent to {sentTo}</h2>
          <p class="muted">It is in the conversation above. Any answer they send will show up here.</p>
        </div>
        <div class="reply-sent-actions">
          <Button size="sm" variant={props.next ? 'quiet' : 'secondary'} icon="reply" onClick={() => setSentTo(null)}>
            Write another
          </Button>
          {props.next && (
            <Button size="sm" variant="primary" iconRight="arrow-right" href={props.next.href}>
              Next: {props.next.name}
            </Button>
          )}
        </div>
      </section>
    );
  }

  const s = detail.suggestion;
  const empty = text.trim().length === 0;
  return (
    <section class="reply" aria-labelledby="reply-title" ref={wrap}>
      <div class="reply-head">
        <h2 id="reply-title">Your answer</h2>
        {s && (
          <span class="reply-by">
            <Icon name={s.by === 'claude' ? 'claude' : s.by === 'person' ? 'edit' : 'sparkles'} size="sm" />
            {s.by === 'claude' ? 'Written by Claude from your website' : s.by === 'person' ? 'Your words' : 'A simple, safe answer'}
          </span>
        )}
      </div>
      {s?.note && (
        <p class="reply-note">
          <Icon name="info" size="sm" /> {s.note}
        </p>
      )}
      <div class="reply-letter">
        <p class="reply-fixed" aria-label="Greeting added when sending">
          {detail.greeting}
        </p>
        <TextArea label="Answer" value={text} onValue={setText} rows={5} maxLength={4000} placeholder="Write your answer here. The greeting and sign-off are added for you." class="reply-text" />
        <p class="reply-fixed reply-signoff" aria-label="Sign-off added when sending">
          {detail.signOff}
        </p>
      </div>
      {s && s.usedFacts.length > 0 && (
        <details class="reply-facts">
          <summary>
            Facts from your website ({s.usedFacts.length})
          </summary>
          <ul>
            {s.usedFacts.map((f) => (
              <li key={f.quote}>
                <q>{f.quote}</q>{' '}
                <a href={f.url} target="_blank" rel="noopener noreferrer">
                  page
                </a>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div class="reply-actions">
        <Button variant="primary" icon="send" loading={sending} disabled={empty} onClick={() => (isDesktop ? void send() : setConfirmSend(true))}>
          Send
        </Button>
        <Button variant="secondary" icon="wand" loading={suggesting} onClick={() => void suggest()}>
          Suggest again
        </Button>
        <span class="grow" />
        <Button variant="quiet" size="sm" onClick={() => void saveDraft()} disabled={text === (s?.text ?? '')}>
          Save for later
        </Button>
      </div>
      <p class="reply-hint muted">Nothing is sent until you press Send. It goes only to {detail.thread.contactName ?? 'this contact'}, from your email account.</p>
      {confirmSend && (
        <ConfirmDialog
          title="Send this reply?"
          message={`It goes to ${detail.thread.contactName ?? 'this contact'} now, from your email account.`}
          confirmLabel="Send"
          onConfirm={send}
          onClose={() => setConfirmSend(false)}
        />
      )}
    </section>
  );
}
