/** Layout pieces: cards, page headers, numbers, tabs, avatars, lists and "Show more". */
import type { ComponentChildren } from 'preact';
import { Link } from '../lib/router.js';
import { formatNumber, initials } from '../lib/format.js';
import { Button } from './Button.js';
import { Icon } from './Icon.js';
import type { Tone } from './feedback.js';

export function Card(props: { children: ComponentChildren; title?: ComponentChildren; actions?: ComponentChildren; footer?: ComponentChildren; flush?: boolean; class?: string; id?: string }) {
  return (
    <section class={`card ${props.class ?? ''}`} id={props.id}>
      {(props.title || props.actions) && (
        <header class="card-head">
          {typeof props.title === 'string' ? <h2>{props.title}</h2> : props.title}
          {props.actions && <div class="row">{props.actions}</div>}
        </header>
      )}
      {props.flush ? props.children : <div class="card-body">{props.children}</div>}
      {props.footer && <footer class="card-foot">{props.footer}</footer>}
    </section>
  );
}

export interface PageHeaderProps {
  title: string;
  description?: ComponentChildren;
  actions?: ComponentChildren;
  /** A back link above the title, e.g. { href: '/emails', label: 'All emails' }. */
  back?: { href: string; label: string };
}

export function PageHeader(props: PageHeaderProps) {
  return (
    <header class="page-header">
      <div class="grow">
        {props.back && (
          <Link href={props.back.href} class="back">
            <Icon name="chevron-left" size="sm" />
            {props.back.label}
          </Link>
        )}
        <h1 id="page-title">{props.title}</h1>
        {props.description && <p>{props.description}</p>}
      </div>
      {props.actions && <div class="row">{props.actions}</div>}
    </header>
  );
}

export function Stat(props: { label: string; value: number | string | null; note?: ComponentChildren; tone?: Tone }) {
  const value = props.value === null ? '–' : typeof props.value === 'number' ? formatNumber(props.value) : props.value;
  return (
    <div class={`stat ${props.tone ? `stat-tone-${props.tone}` : ''}`}>
      <span class="stat-label">{props.label}</span>
      <span class="stat-value">{value}</span>
      {props.note && <span class="stat-note">{props.note}</span>}
    </div>
  );
}

export interface TabItem<T extends string> {
  value: T;
  label: string;
  count?: number;
}

/** Tabs that filter the content below (they do not change the address). Arrow keys move between them. */
export function Tabs<T extends string>(props: { label: string; value: T; items: readonly TabItem<T>[]; onValue: (value: T) => void }) {
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const index = props.items.findIndex((i) => i.value === props.value);
    const next = props.items[(index + (event.key === 'ArrowRight' ? 1 : -1) + props.items.length) % props.items.length];
    if (!next) return;
    event.preventDefault();
    props.onValue(next.value);
    const list = event.currentTarget as HTMLElement;
    window.requestAnimationFrame(() => list.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
  };
  return (
    <div class="tabs" role="tablist" aria-label={props.label} onKeyDown={onKey}>
      {props.items.map((item) => {
        const selected = item.value === props.value;
        return (
          <button key={item.value} type="button" role="tab" class="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} onClick={() => props.onValue(item.value)}>
            {item.label}
            {item.count !== undefined && <span class="badge">{formatNumber(item.count)}</span>}
          </button>
        );
      })}
    </div>
  );
}

const AVATAR_COLOURS = ['#5B4CDB', '#18794E', '#A35200', '#0B6BCB', '#B4236C', '#0F766E', '#7A4FBF', '#9A3412'];

/** Initials on a colour picked from the name, so the same person always looks the same. */
export function Avatar(props: { name: string | null; size?: 'sm' | 'md' | 'lg' }) {
  const name = props.name ?? '';
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const colour = AVATAR_COLOURS[hash % AVATAR_COLOURS.length];
  return (
    <span class={`avatar ${props.size && props.size !== 'md' ? `avatar-${props.size}` : ''}`} style={{ background: colour }} aria-hidden="true">
      {initials(name)}
    </span>
  );
}

export function List(props: { children: ComponentChildren; label?: string; class?: string }) {
  return (
    <div class={`list ${props.class ?? ''}`} role="list" aria-label={props.label}>
      {props.children}
    </div>
  );
}

export interface ListRowProps {
  title: ComponentChildren;
  subtitle?: ComponentChildren;
  meta?: ComponentChildren;
  leading?: ComponentChildren;
  trailing?: ComponentChildren;
  href?: string;
  onClick?: () => void;
  selected?: boolean;
}

export function ListRow(props: ListRowProps) {
  const inner = (
    <>
      {props.leading}
      <div class="list-row-main">
        <div class="list-row-title">{props.title}</div>
        {props.subtitle && <div class="list-row-sub">{props.subtitle}</div>}
      </div>
      {props.meta && <div class="list-row-meta">{props.meta}</div>}
      {props.trailing}
    </>
  );
  if (props.href) {
    return (
      <div role="listitem">
        <Link href={props.href} class="list-row" aria-current={props.selected ? 'page' : undefined}>
          {inner}
        </Link>
      </div>
    );
  }
  if (props.onClick) {
    return (
      <div role="listitem">
        <button type="button" class="list-row" aria-selected={props.selected} onClick={props.onClick}>
          {inner}
        </button>
      </div>
    );
  }
  return (
    <div role="listitem" class="list-row">
      {inner}
    </div>
  );
}

/** "Show more" for long lists: loads the next page and keeps what is already shown. */
export function Pagination(props: { hasMore: boolean; loading?: boolean; onMore: () => void; label?: string }) {
  if (!props.hasMore) return null;
  return (
    <div class="show-more">
      <Button variant="secondary" loading={props.loading} onClick={props.onMore} icon="chevron-down">
        {props.label ?? 'Show more'}
      </Button>
    </div>
  );
}
