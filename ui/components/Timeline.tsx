/** The updates timeline: what happened, newest first, each linking to its detail. */
import type { UpdateItem } from '../../src/api/contract.js';
import { formatDateTime, formatRelative } from '../lib/format.js';
import { Link } from '../lib/router.js';
import { Dot, LabelChip, type Tone } from './feedback.js';

export interface TimelineProps {
  items: readonly UpdateItem[];
  /** Fixed "now" for relative times (tests, and to keep a list consistent while it is open). */
  now?: Date;
  /** Hide the "who did it" part, e.g. on a contact's own history. */
  hideActor?: boolean;
  onNavigate?: () => void;
}

export function Timeline(props: TimelineProps) {
  const now = props.now ?? new Date();
  return (
    <ol class="timeline">
      {props.items.map((item) => (
        <li key={item.id} class={`timeline-item ${item.unread ? 'timeline-unread' : ''}`}>
          <span class="timeline-dot">
            <Dot tone={item.tone as Tone} />
          </span>
          <div class="timeline-main">
            {item.href ? (
              <Link href={item.href} class="timeline-title" onClick={props.onNavigate}>
                {item.title}
              </Link>
            ) : (
              <span class="timeline-title">{item.title}</span>
            )}
            {item.body && <span class="timeline-body">{item.body}</span>}
            <span class="timeline-meta">
              <time dateTime={item.at} title={formatDateTime(item.at)}>
                {formatRelative(item.at, now)}
              </time>
              {!props.hideActor && item.actor && <span>· {item.actor}</span>}
              {item.label && <LabelChip label={item.label} />}
              {item.unread && <span class="visually-hidden">(new)</span>}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}
