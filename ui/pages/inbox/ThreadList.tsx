/** The left pane: filter tabs with counts, search, the mailbox line and the conversations. */
import type { InboxFilter, InboxPage, ThreadListItem } from '../../../src/api/contract.js';
import { Avatar, Banner, Button, Chip, LabelChip, Pagination, Skeleton, Tabs, TextField } from '../../components/index.js';
import { formatRelative } from '../../lib/format.js';
import { Link } from '../../lib/router.js';
import { MailboxLine } from './MailboxLine.js';
import { InboxEmpty } from './InboxEmpty.js';

export const FILTER_TABS: ReadonlyArray<{ value: InboxFilter; label: string }> = [
  { value: 'needs_reply', label: 'Needs reply' },
  { value: 'interested', label: 'Interested' },
  { value: 'all', label: 'All' },
  { value: 'done', label: 'Done' },
];

export function threadHref(id: number, filter: InboxFilter): string {
  return filter === 'needs_reply' ? `/inbox/${id}` : `/inbox/${id}?filter=${filter}`;
}

export function ThreadList(props: {
  page: InboxPage | null;
  items: ThreadListItem[];
  loading: boolean;
  loadingMore: boolean;
  filter: InboxFilter;
  search: string;
  selectedId: number | null;
  onFilter: (f: InboxFilter) => void;
  onSearch: (q: string) => void;
  onMore: () => void;
  onChecked: () => void;
  /** 'first': nothing could be loaded yet; 'refresh': a background check failed. */
  error: 'first' | 'refresh' | null;
  onRetry: () => void;
}) {
  const counts = props.page?.counts;
  return (
    <section class="inbox-list" aria-label="Conversations">
      <div class="inbox-list-head">
        <Tabs
          label="Show"
          value={props.filter}
          onValue={props.onFilter}
          items={FILTER_TABS.map((t) => ({ ...t, count: t.value === 'all' || t.value === 'done' ? undefined : counts?.[t.value] }))}
        />
        <TextField label="Search the inbox" value={props.search} onValue={props.onSearch} placeholder="Search by name, subject or summary" class="inbox-search" />
        {props.page && <MailboxLine status={props.page.mailbox} onChecked={props.onChecked} />}
      </div>
      {props.error === 'refresh' && props.items.length > 0 && <p class="muted inbox-refresh-note" role="status">Could not refresh just now. We will try again shortly.</p>}
      {props.error === 'first' && props.items.length === 0 && !props.loading ? (
        <Banner tone="problem" inline actions={<Button size="sm" onClick={props.onRetry}>Try again</Button>}>
          Could not load your replies. Check your internet and try again.
        </Banner>
      ) : props.loading && props.items.length === 0 ? (
        <div class="inbox-skeleton">
          <Skeleton lines={3} label="Loading conversations" />
          <Skeleton lines={3} />
          <Skeleton lines={3} />
        </div>
      ) : props.items.length === 0 ? (
        <InboxEmpty filter={props.filter} searching={props.search.trim().length > 0} mailbox={props.page?.mailbox ?? null} total={counts?.all ?? 0} />
      ) : (
        <ul class="inbox-rows" role="list">
          {props.items.map((t) => (
            <ThreadRow key={t.id} t={t} selected={t.id === props.selectedId} href={threadHref(t.id, props.filter)} />
          ))}
        </ul>
      )}
      <Pagination hasMore={Boolean(props.page?.nextCursor)} loading={props.loadingMore} onMore={props.onMore} label="Show older conversations" />
    </section>
  );
}

function ThreadRow(props: { t: ThreadListItem; selected: boolean; href: string }) {
  const { t } = props;
  const who = t.contactName ?? t.contactEmail;
  return (
    <li class={`inbox-row ${props.selected ? 'is-selected' : ''} ${t.unread ? 'is-unread' : ''}`} data-thread-id={t.id}>
      <Link href={props.href} class="inbox-row-link" aria-current={props.selected ? 'page' : undefined}>
        <span class="inbox-row-dot" aria-hidden="true">{t.unread && <span class="inbox-unread-dot" />}</span>
        <Avatar name={who} size="sm" />
        <span class="inbox-row-main">
          <span class="inbox-row-top">
            <span class="inbox-row-name truncate">
              {t.unread && <span class="visually-hidden">Unread. </span>}
              {who}
            </span>
            <time class="inbox-row-time" dateTime={t.lastMessageAt}>
              {formatRelative(t.lastMessageAt)}
            </time>
          </span>
          <span class="inbox-row-summary">{t.summary ?? t.snippet}</span>
          <span class="inbox-row-bottom">
            {t.label && <LabelChip label={t.label} />}
            {t.doNotEmail && <Chip tone="problem">Do not email</Chip>}
            <span class="inbox-row-subject truncate">{t.subject}</span>
          </span>
        </span>
      </Link>
    </li>
  );
}
