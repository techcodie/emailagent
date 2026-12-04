/**
 * Emails: every weekly email with its stage and numbers, newest first, with a stage filter.
 * Approvers can ask for a draft now instead of waiting for the weekly time.
 */
import { useEffect, useState } from 'preact/hooks';
import type { EmailListItem, EmailStage } from '../../src/api/contract.js';
import { Button, Card, DataTable, EmptyState, PageHeader, Pagination, Skeleton, Tabs, useToast, type Column } from '../components/index.js';
import { api, errorMessage } from '../lib/api.js';
import { formatDate, formatNumber } from '../lib/format.js';
import { useDocumentTitle } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';
import { useCan, useSession } from '../lib/session.js';
import './emails/emails.css';
import { StageChip } from './emails/stage.js';

type Filter = 'all' | EmailStage;

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'waiting_for_ok', label: 'Waiting for your OK' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'sending', label: 'Sending' },
  { value: 'paused', label: 'Paused' },
  { value: 'sent', label: 'Sent' },
  { value: 'draft', label: 'Drafts' },
];

const COLUMNS: Column<EmailListItem>[] = [
  {
    key: 'subject',
    header: 'Email',
    cell: (e) => (
      <span class="email-cell">
        <span class="email-subject">{e.subject}</span>
        <span class="email-feature">{e.featureName}</span>
      </span>
    ),
  },
  { key: 'group', header: 'Group', cell: (e) => e.segmentLabel, hideOnPhone: true },
  { key: 'stage', header: 'Stage', cell: (e) => <StageChip stage={e.stage} /> },
  { key: 'date', header: 'Date', cell: (e) => formatDate(e.sentAt ?? e.sendAt ?? e.createdAt) },
  { key: 'sent', header: 'Sent', numeric: true, cell: (e) => formatNumber(e.numbers.sent) },
  { key: 'clicks', header: 'Clicks', numeric: true, cell: (e) => formatNumber(e.numbers.clicks) },
  { key: 'replies', header: 'Replies', numeric: true, cell: (e) => formatNumber(e.numbers.replies) },
];

export function DraftNowButton(props: { variant?: 'primary' | 'secondary' }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const draft = async () => {
    setBusy(true);
    try {
      const result = await api('POST /api/emails/draft-now', { body: {} });
      if (result.emailId !== null) {
        toast.show(result.outcome === 'pending_approval' ? 'Draft written. It is waiting for your OK.' : result.message, { tone: result.outcome === 'blocked' ? 'attention' : 'good' });
        navigate(`/emails/${result.emailId}`);
      } else toast.show(result.message, { tone: result.outcome === 'failed' ? 'problem' : 'neutral' });
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant={props.variant ?? 'primary'} icon="sparkles" loading={busy} onClick={() => void draft()}>
      Draft one now
    </Button>
  );
}

export default function Page(_props: { params: Record<string, string> }) {
  const { info } = useSession();
  const canDraft = useCan('approver');
  const [filter, setFilter] = useState<Filter>('all');
  const [items, setItems] = useState<EmailListItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useDocumentTitle('Emails', info?.brand.companyName);

  const load = async (from: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const query = { ...(filter === 'all' ? {} : { stage: filter }), ...(from ? { cursor: from } : {}), limit: 25 };
      const page = await api('GET /api/emails', { query });
      setItems((old) => (from && old ? [...old, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setItems(null);
    void load(null);
  }, [filter]);

  return (
    <>
      <PageHeader title="Emails" description="Every weekly email, with where it stands and how it did." actions={canDraft ? <DraftNowButton /> : undefined} />
      <Card flush>
        <div class="emails-tabs">
          <Tabs label="Show emails" value={filter} items={FILTERS} onValue={setFilter} />
        </div>
        {error && !items ? (
          <EmptyState icon="alert" title="Emails could not load" actions={<Button onClick={() => void load(null)}>Try again</Button>}>
            {error}
          </EmptyState>
        ) : !items ? (
          <div class="card-body">
            <Skeleton lines={6} label="Loading emails" />
          </div>
        ) : items.length === 0 ? (
          filter === 'all' ? (
            <EmptyState icon="mail" title="No weekly emails yet" actions={canDraft ? <DraftNowButton variant="secondary" /> : undefined}>
              The first one is drafted at the weekly time from a feature on your website. You can also ask for one now.
            </EmptyState>
          ) : (
            <EmptyState icon="mail" title="Nothing here right now">
              No email is at this stage. Pick “All” to see every email.
            </EmptyState>
          )
        ) : (
          <>
            <DataTable label="Weekly emails" columns={COLUMNS} rows={items} rowKey={(e) => e.id} rowHref={(e) => `/emails/${e.id}`} />
            <Pagination hasMore={cursor !== null} loading={loading} onMore={() => void load(cursor)} />
          </>
        )}
      </Card>
    </>
  );
}
