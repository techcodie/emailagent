/**
 * Inbox: replies to the weekly emails, each with a label, a one-line summary and a suggested answer.
 * Two panes on desktop (list and thread); one pane with a back link on phones. Handles /inbox and
 * /inbox/:threadId.
 */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { InboxFilter, InboxPage, ThreadDetail, ThreadListItem } from '../../src/api/contract.js';
import { PageHeader } from '../components/index.js';
import { api, errorMessage } from '../lib/api.js';
import { announceInboxCount, useDocumentTitle, useHotkeys, useIsDesktop, usePoll } from '../lib/hooks.js';
import { navigate, useQueryParam } from '../lib/router.js';
import { useCan, useSession } from '../lib/session.js';
import { FILTER_TABS, ThreadList, threadHref } from './inbox/ThreadList.js';
import { ThreadView } from './inbox/ThreadView.js';
import './inbox/inbox.css';

const FILTERS = FILTER_TABS.map((t) => t.value);

export default function Page(props: { params: Record<string, string> }) {
  const threadId = /^\d+$/.test(props.params.threadId ?? '') ? Number(props.params.threadId) : null;
  const queryFilter = useQueryParam('filter');
  const filter: InboxFilter = FILTERS.includes(queryFilter as InboxFilter) ? (queryFilter as InboxFilter) : 'needs_reply';
  const isDesktop = useIsDesktop();
  const { info } = useSession();
  const canAct = useCan('approver');
  useDocumentTitle('Inbox', info?.brand.companyName);

  const [search, setSearch] = useState('');
  const [page, setPage] = useState<InboxPage | null>(null);
  const [items, setItems] = useState<ThreadListItem[]>([]);
  const [loading, setLoading] = useState(true);
  // Never shown as "all caught up": a failed load would hide replies that are waiting.
  const [listError, setListError] = useState<'first' | 'refresh' | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState(0);
  const loadedOnce = useRef(false);
  const searchRef = useRef(search);
  searchRef.current = search;
  const openRef = useRef<{ id: number; lastMessageAt: string } | null>(null);
  openRef.current = detail ? { id: detail.thread.id, lastMessageAt: detail.thread.lastMessageAt } : null;
  const reloadOpen = useRef<(id: number) => void>(() => undefined);

  const loadList = useCallback(async () => {
    try {
      const q = searchRef.current.trim();
      const next = await api('GET /api/inbox', { query: { filter, ...(q ? { q } : {}) } });
      setPage(next);
      setItems(next.items);
      setListError(null);
      loadedOnce.current = true;
      announceInboxCount(next.counts.needs_reply);
      // A new message in the open conversation shows up without reopening it.
      const open = openRef.current;
      const fresh = open ? next.items.find((t) => t.id === open.id) : undefined;
      if (open && fresh && fresh.lastMessageAt !== open.lastMessageAt) reloadOpen.current(open.id);
    } catch {
      // The list keeps what it showed; the next poll tries again.
      setListError((prev) => (prev === 'first' || !loadedOnce.current ? 'first' : 'refresh'));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    setLoading(true);
    const timer = window.setTimeout(() => void loadList(), search ? 200 : 0);
    return () => window.clearTimeout(timer);
  }, [loadList, search]);
  usePoll(loadList, 30_000);

  const loadThread = useCallback(async (id: number) => {
    setDetailError(null);
    try {
      setDetail(await api('GET /api/inbox/threads/:id', { params: { id: String(id) } }));
    } catch (err) {
      setDetail(null);
      setDetailError(errorMessage(err) || 'This conversation could not be opened.');
    }
  }, []);

  reloadOpen.current = (id: number) => void loadThread(id);

  useEffect(() => {
    if (threadId === null) {
      setDetail(null);
      return;
    }
    if (detail?.thread.id !== threadId) setDetail(null);
    void loadThread(threadId).then(() => {
      // Opening marks it read: the list shows that at once.
      setItems((list) => list.map((t) => (t.id === threadId ? { ...t, unread: false } : t)));
    });
  }, [threadId]);

  // On desktop, the first conversation opens by itself so the right pane is never empty.
  useEffect(() => {
    const first = items[0];
    if (isDesktop && threadId === null && first) navigate(threadHref(first.id, filter), { replace: true });
  }, [isDesktop, threadId, items, filter]);

  const onChange = (next: ThreadDetail) => {
    setDetail(next);
    setItems((list) => list.map((t) => (t.id === next.thread.id ? next.thread : t)));
    void loadList();
  };

  const more = async () => {
    if (!page?.nextCursor) return;
    setLoadingMore(true);
    try {
      const q = search.trim();
      const next = await api('GET /api/inbox', { query: { filter, cursor: page.nextCursor, ...(q ? { q } : {}) } });
      setPage(next);
      setItems((list) => [...list, ...next.items]);
    } finally {
      setLoadingMore(false);
    }
  };

  // After a reply is sent, the next conversation that still needs one is a tap away.
  const nextUp = (() => {
    const index = items.findIndex((t) => t.id === threadId);
    const waiting = (t: ThreadListItem) => t.id !== threadId && t.needsReply && !t.done;
    const next = items.slice(index + 1).find(waiting) ?? items.find(waiting);
    return next ? { href: threadHref(next.id, filter), name: next.contactName ?? next.contactEmail } : null;
  })();

  const move = (step: 1 | -1) => {
    const index = items.findIndex((t) => t.id === threadId);
    const next = items[index === -1 ? 0 : Math.min(Math.max(index + step, 0), items.length - 1)];
    if (next) navigate(threadHref(next.id, filter));
  };

  useHotkeys({
    j: () => move(1),
    k: () => move(-1),
    e: () => {
      if (!detail || !canAct) return;
      void api('POST /api/inbox/threads/:id/done', { params: { id: String(detail.thread.id) }, body: { done: !detail.thread.done } }).then(onChange);
    },
    r: (event) => {
      if (!detail || !canAct) return;
      event.preventDefault();
      setFocusKey((n) => n + 1);
    },
  });

  const setFilter = (f: InboxFilter) => navigate(f === 'needs_reply' ? '/inbox' : `/inbox?filter=${f}`);
  const showList = isDesktop || threadId === null;
  const showThread = threadId !== null;
  const backHref = filter === 'needs_reply' ? '/inbox' : `/inbox?filter=${filter}`;

  return (
    <div class={`inbox ${showThread ? 'has-thread' : ''}`}>
      {showList && !isDesktop && <PageHeader title="Inbox" description="Replies to your weekly emails, with a suggested answer for each." />}
      <div class="inbox-panes">
        {showList && (
          <ThreadList
            page={page}
            items={items}
            loading={loading}
            loadingMore={loadingMore}
            filter={filter}
            search={search}
            selectedId={threadId}
            onFilter={setFilter}
            onSearch={setSearch}
            onMore={() => void more()}
            onChecked={() => void loadList()}
            error={listError}
            onRetry={() => {
              setLoading(true);
              void loadList();
            }}
          />
        )}
        {showThread ? (
          <ThreadView detail={detail} error={detailError} backHref={backHref} focusKey={focusKey} onChange={onChange} next={nextUp} />
        ) : (
          isDesktop && (
            <section class="thread thread-placeholder" aria-hidden="true">
              <p class="muted">Pick a conversation on the left.</p>
            </section>
          )
        )}
      </div>
    </div>
  );
}
