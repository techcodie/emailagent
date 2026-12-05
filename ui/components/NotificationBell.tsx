/**
 * The bell in the top bar: a count of unread updates, and the newest updates in a popover
 * (a full sheet on phones). Opening it marks them as read.
 */
import { createPortal } from 'preact/compat';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { UpdateItem } from '../../src/api/contract.js';
import { api, errorMessage } from '../lib/api.js';
import { badgeCount } from '../lib/format.js';
import { useIsDesktop, usePoll } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';
import { useSession } from '../lib/session.js';
import { Button, IconButton } from './Button.js';
import { EmptyState, Skeleton } from './feedback.js';
import { useFocusTrap } from './Modal.js';
import { Timeline } from './Timeline.js';

export function NotificationBell() {
  const { info, setUnread } = useSession();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<UpdateItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const desktop = useIsDesktop();
  const panelId = useId();
  const unread = info?.unreadUpdates ?? 0;
  // Red is kept for problems (the newest unread update is one, or sending is stopped); ordinary news is a calm brand count.
  const [problemNews, setProblemNews] = useState(false);
  const urgent = problemNews || Boolean(info?.sendingStopped);

  usePoll(async () => {
    try {
      const page = await api('GET /api/updates', { query: { unread: '1', limit: 1 } });
      setUnread(page.unread);
      setProblemNews(page.unread > 0 && page.items.some((u) => u.tone === 'problem'));
    } catch {
      // The count is a nicety; a failed check simply waits for the next one.
    }
  }, 60_000, Boolean(info?.user));

  const load = async () => {
    setError(null);
    try {
      const page = await api('GET /api/updates', { query: { limit: 20 } });
      setItems(page.items);
      const newest = page.items[0];
      if (newest && page.unread > 0) {
        const answer = await api('POST /api/updates/read', { body: { upToId: newest.id } });
        setUnread(answer.unread);
        setProblemNews(false);
      }
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next) void load();
  };

  const label = unread > 0 ? `Updates, ${unread} new` : 'Updates';
  return (
    <div class="topbar-actions">
      <IconButton icon="bell" label={label} expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined} onClick={toggle}>
        {unread > 0 && (
          <span class={`bell-count ${urgent ? 'bell-count-problem' : ''}`} aria-hidden="true">
            {badgeCount(unread)}
          </span>
        )}
      </IconButton>
      {open && <BellPanel id={panelId} desktop={desktop} items={items} error={error} onClose={() => setOpen(false)} onRetry={() => void load()} />}
    </div>
  );
}

function BellPanel(props: { id: string; desktop: boolean; items: UpdateItem[] | null; error: string | null; onClose: () => void; onRetry: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, props.onClose);
  useEffect(() => {
    if (!props.desktop) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (ref.current && target && !ref.current.contains(target) && !(target instanceof Element && target.closest('.icon-btn[aria-haspopup="dialog"]'))) props.onClose();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [props.desktop, props.onClose]);

  const body = props.error ? (
    <EmptyState icon="alert" title="Updates could not load" actions={<Button onClick={props.onRetry}>Try again</Button>}>
      {props.error}
    </EmptyState>
  ) : props.items === null ? (
    <Skeleton lines={5} />
  ) : props.items.length === 0 ? (
    <EmptyState icon="bell" title="Nothing new yet">
      Updates appear here as things happen: drafts, approvals, sending and replies.
    </EmptyState>
  ) : (
    <Timeline items={props.items} onNavigate={props.onClose} />
  );

  const seeAll = (
    <Button
      variant="quiet"
      size="sm"
      iconRight="arrow-right"
      onClick={() => {
        props.onClose();
        navigate('/updates');
      }}
    >
      See all updates
    </Button>
  );

  if (props.desktop) {
    return (
      <div ref={ref} id={props.id} class="popover bell-panel" role="dialog" aria-modal="false" aria-label="Updates" tabIndex={-1}>
        <div class="bell-head">
          <h2 style={{ fontSize: 'var(--t3)' }}>Updates</h2>
          <IconButton icon="x" label="Close updates" size="sm" onClick={props.onClose} />
        </div>
        <div class="bell-list">{body}</div>
        <div class="bell-foot">{seeAll}</div>
      </div>
    );
  }
  // On phones the sheet covers the screen. It is rendered at the end of the page because the
  // blurred top bar would otherwise clip anything fixed inside it.
  return createPortal(
    <div ref={ref} id={props.id} class="sheet" role="dialog" aria-modal="true" aria-label="Updates" tabIndex={-1}>
      <div class="sheet-head">
        <h2>Updates</h2>
        <IconButton icon="x" label="Close updates" onClick={props.onClose} />
      </div>
      <div class="sheet-body">{body}</div>
      <div class="bell-foot">{seeAll}</div>
    </div>,
    document.body,
  );
}
