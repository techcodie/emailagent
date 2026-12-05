/**
 * One message in a thread. Theirs is shown as escaped plain text; "Show original formatting" opens
 * the cleaned HTML in a sandboxed frame, and remote images load only after "Show images".
 */
import { useState } from 'preact/hooks';
import type { ThreadMessage } from '../../../src/api/contract.js';
import { Button, Icon, LabelChip } from '../../components/index.js';
import { formatDate, formatDateTime, shortenLinks } from '../../lib/format.js';

const QUOTE_START = /^(On .{0,300}wrote:\s*$|-{2,}\s*Original Message|-{2,}\s*Forwarded message|>)/i;

/** Splits off the quoted history ("On … wrote:" and the lines after it), shown only on request. */
export function splitQuoted(text: string): { body: string; quoted: string } {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => QUOTE_START.test(line.trim()));
  if (at <= 0) return { body: text, quoted: '' };
  return { body: lines.slice(0, at).join('\n').trimEnd(), quoted: lines.slice(at).join('\n').trim() };
}

export function Message(props: { m: ThreadMessage; companyName: string }) {
  const { m } = props;
  const [formatted, setFormatted] = useState(false);
  const [images, setImages] = useState(false);
  const [showQuoted, setShowQuoted] = useState(false);
  const weekly = m.direction === 'out' && m.kind === 'campaign';
  // Our weekly email is one line until tapped, so the customer's reply and the answer come first.
  const [open, setOpen] = useState(!weekly);
  const { body, quoted } = m.direction === 'in' ? splitQuoted(m.text) : { body: shortenLinks(m.text), quoted: '' };
  const ours = m.direction === 'out';
  const who = ours ? (weekly ? `${props.companyName} · weekly email` : `${m.sentBy ?? props.companyName} · reply`) : (m.fromName ?? m.fromEmail);
  if (weekly && !open) {
    return (
      <button type="button" class="msg-sent-line" aria-expanded={false} onClick={() => setOpen(true)}>
        <Icon name="mail" size="sm" />
        <span class="msg-sent-text">
          You sent <span class="msg-sent-subject">{m.subject}</span>
        </span>
        <time class="msg-time" dateTime={m.at}>
          {formatDate(m.at)}
        </time>
        <Icon name="chevron-down" size="sm" />
      </button>
    );
  }
  return (
    <article class={`msg ${ours ? 'msg-ours' : 'msg-theirs'} ${m.kind === 'auto' ? 'msg-auto' : ''}`} aria-label={`${ours ? 'Sent' : 'From'} ${who}`}>
      <header class="msg-head">
        <span class="msg-who">
          {ours && <Icon name={weekly ? 'mail' : 'reply'} size="sm" />}
          <span class="truncate">{who}</span>
        </span>
        <time class="msg-time" dateTime={m.at}>
          {formatDateTime(m.at)}
        </time>
      </header>
      {weekly && <p class="msg-subject">{m.subject}</p>}
      {!ours && m.label && m.kind === 'auto' && (
        <div class="msg-label">
          <LabelChip label={m.label} />
        </div>
      )}
      {formatted && m.htmlUrl ? (
        <div class="msg-html">
          <iframe
            title={`Original formatting of the message from ${who}`}
            src={`${m.htmlUrl}${images ? '?images=1' : ''}`}
            sandbox=""
            referrerpolicy="no-referrer"
            loading="lazy"
          />
        </div>
      ) : (
        <>
          <div class="msg-text">{body}</div>
          {quoted && showQuoted && <div class="msg-quoted">{quoted}</div>}
        </>
      )}
      {weekly && (
        <footer class="msg-actions">
          <Button size="sm" variant="quiet" icon="chevron-down" class="msg-hide" aria-expanded={true} onClick={() => setOpen(false)}>
            Hide our email
          </Button>
        </footer>
      )}
      {!ours && (m.htmlUrl || quoted) && (
        <footer class="msg-actions">
          {quoted && !formatted && (
            <Button size="sm" variant="quiet" icon={showQuoted ? 'chevron-down' : 'chevron-right'} onClick={() => setShowQuoted(!showQuoted)} aria-expanded={showQuoted}>
              {showQuoted ? 'Hide earlier messages' : 'Show earlier messages'}
            </Button>
          )}
          {m.htmlUrl && (
            <Button size="sm" variant="quiet" icon={formatted ? 'mail' : 'eye'} onClick={() => setFormatted(!formatted)}>
              {formatted ? 'Show as plain text' : 'Show original formatting'}
            </Button>
          )}
          {formatted && m.hasRemoteImages && !images && (
            <Button size="sm" variant="quiet" icon="image" onClick={() => setImages(true)} title="Pictures from the internet can tell the sender you opened the email">
              Show images
            </Button>
          )}
        </footer>
      )}
    </article>
  );
}
