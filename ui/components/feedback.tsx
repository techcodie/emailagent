/** Small pieces that tell the person what is going on: chips, badges, banners, empty states. */
import type { ComponentChildren } from 'preact';
import type { InboxLabel, UpdateTone } from '../../src/api/contract.js';
import { Icon, type IconName } from './Icon.js';

export type Tone = 'neutral' | 'good' | 'attention' | 'problem' | 'info';

export function Chip(props: { tone?: Tone; children: ComponentChildren; dot?: boolean; title?: string; class?: string }) {
  const tone = props.tone ?? 'neutral';
  return (
    <span class={`chip ${tone === 'neutral' ? '' : `chip-${tone}`} ${props.class ?? ''}`} title={props.title}>
      {props.dot && <Dot tone={tone} />}
      {props.children}
    </span>
  );
}

/** Plain words and a tone for each inbox label, shared by the inbox, Home and the timeline. */
export const LABEL_TEXT: Record<InboxLabel, { text: string; tone: Tone }> = {
  interested: { text: 'Interested', tone: 'good' },
  question: { text: 'Question', tone: 'info' },
  wants_call: { text: 'Wants a call', tone: 'good' },
  not_interested: { text: 'Not interested', tone: 'neutral' },
  unsubscribe_request: { text: 'Asked to stop', tone: 'attention' },
  out_of_office: { text: 'Out of office', tone: 'neutral' },
  auto_reply_or_bounce: { text: 'Automatic reply', tone: 'neutral' },
  other: { text: 'Other', tone: 'neutral' },
};

export function LabelChip({ label }: { label: InboxLabel }) {
  const { text, tone } = LABEL_TEXT[label];
  return <Chip tone={tone}>{text}</Chip>;
}

export function toneOf(tone: UpdateTone): Tone {
  return tone;
}

export function Badge(props: { children: ComponentChildren; tone?: 'neutral' | 'brand' | 'problem'; label?: string }) {
  return (
    <span class={`badge ${props.tone && props.tone !== 'neutral' ? `badge-${props.tone}` : ''}`} aria-label={props.label}>
      {props.children}
    </span>
  );
}

export function Dot(props: { tone?: Tone | 'unread'; label?: string }) {
  const tone = props.tone ?? 'neutral';
  return <span class={`dot ${tone === 'neutral' ? '' : `dot-${tone}`}`} role={props.label ? 'img' : undefined} aria-label={props.label} aria-hidden={props.label ? undefined : 'true'} />;
}

const BANNER_ICON: Record<Tone, IconName> = { neutral: 'info', info: 'info', good: 'check-circle', attention: 'alert', problem: 'alert' };

export interface BannerProps {
  tone?: Tone;
  icon?: IconName;
  children: ComponentChildren;
  /** Buttons or links at the end. */
  actions?: ComponentChildren;
  /** A rounded box inside a page, rather than a full-width strip under the top bar. */
  inline?: boolean;
  role?: 'status' | 'alert';
}

export function Banner(props: BannerProps) {
  const tone = props.tone ?? 'info';
  return (
    <div class={`banner banner-${tone} ${props.inline ? 'banner-inline' : ''}`} role={props.role ?? (tone === 'problem' ? 'alert' : 'status')}>
      <Icon name={props.icon ?? BANNER_ICON[tone]} size="sm" />
      <div class="banner-text">{props.children}</div>
      {props.actions && <div class="row">{props.actions}</div>}
    </div>
  );
}

export interface EmptyStateProps {
  icon?: IconName;
  title: string;
  /** Always say what to do next. */
  children?: ComponentChildren;
  actions?: ComponentChildren;
}

export function EmptyState(props: EmptyStateProps) {
  return (
    <div class="empty">
      <div class="empty-icon" aria-hidden="true">
        <Icon name={props.icon ?? 'sparkles'} />
      </div>
      <h2>{props.title}</h2>
      {props.children && <p>{props.children}</p>}
      {props.actions && <div class="row">{props.actions}</div>}
    </div>
  );
}

/** Grey shapes in place of content that is loading, so the page does not jump. */
export function Skeleton(props: { lines?: number; block?: boolean; width?: string; label?: string }) {
  if (props.block) return <div class="skeleton skeleton-block" aria-hidden="true" />;
  const lines = props.lines ?? 3;
  return (
    <div class="stack-sm" role="status" aria-label={props.label ?? 'Loading'}>
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} class="skeleton skeleton-line" style={{ width: props.width ?? (i === lines - 1 && lines > 1 ? '60%' : '100%') }} />
      ))}
    </div>
  );
}

/** A key on the keyboard, for shortcut hints: <KeyHint keys={['g', 'i']} />. */
export function KeyHint({ keys }: { keys: string[] }) {
  return (
    <span class="row" style={{ gap: '4px' }}>
      {keys.map((k) => (
        <kbd key={k} class="kbd">
          {k}
        </kbd>
      ))}
    </span>
  );
}
