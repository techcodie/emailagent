/**
 * Updates: everything that happened, A to Z, newest first, each linking to its detail. Opening the
 * page marks what is shown as read; "Show older" loads the next page.
 */
import { useEffect, useState } from 'preact/hooks';
import type { UpdateItem } from '../../src/api/contract.js';
import { Button, Card, EmptyState, PageHeader, Pagination, Skeleton, Timeline } from '../components/index.js';
import { api, errorMessage } from '../lib/api.js';
import { useDocumentTitle } from '../lib/hooks.js';
import { useSession } from '../lib/session.js';
import './home/home.css';

export default function Page(_props: { params: Record<string, string> }) {
  const { info, setUnread } = useSession();
  const [items, setItems] = useState<UpdateItem[] | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDocumentTitle('Updates', info?.brand.companyName);

  const load = async (before?: number) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api('GET /api/updates', { query: before ? { before, limit: 30 } : { limit: 30 } });
      setItems((old) => (before && old ? [...old, ...page.items] : page.items));
      setNextBefore(page.nextBefore);
      const newest = page.items[0];
      if (!before && newest && page.unread > 0) {
        const answer = await api('POST /api/updates/read', { body: { upToId: newest.id } });
        setUnread(answer.unread);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <div class="updates-page">
      <PageHeader title="Updates" description="Everything that happened, newest first. Tap one to see the details." />
      <Card>
        {error && !items ? (
          <EmptyState icon="alert" title="Updates could not load" actions={<Button onClick={() => void load()}>Try again</Button>}>
            {error}
          </EmptyState>
        ) : !items ? (
          <Skeleton lines={8} label="Loading updates" />
        ) : items.length === 0 ? (
          <EmptyState icon="bell" title="Nothing has happened yet">
            Updates appear here as things happen: drafts, approvals, sending and replies. Your first weekly draft starts it off.
          </EmptyState>
        ) : (
          <>
            <Timeline items={items} />
            <Pagination hasMore={nextBefore !== null} loading={loading} onMore={() => nextBefore !== null && void load(nextBefore)} label="Show older" />
          </>
        )}
      </Card>
    </div>
  );
}
