/**
 * Contacts: search and filter everyone by standing and group, add one person, import a
 * spreadsheet, and (owner) download the list. Each row opens the person's page.
 */
import { useEffect, useState } from 'preact/hooks';
import type { ContactFilter, ContactListItem, ContactsPage } from '../../src/api/contract.js';
import { Banner, Button, DataTable, EmptyState, PageHeader, Pagination, Select, Skeleton, Tabs, TextField, type Column } from '../components/index.js';
import { api, errorMessage, queryString } from '../lib/api.js';
import { formatDate } from '../lib/format.js';
import { useApi } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';
import { useCan } from '../lib/session.js';
import { AddContactModal } from './contacts/ContactForm.js';
import { StandingChip } from './contacts/standing.js';
import './settings/settings.css';

const TABS: Array<{ value: ContactFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'can_email', label: 'Can be emailed' },
  { value: 'kept_only', label: 'Kept only (no consent)' },
  { value: 'do_not_email', label: 'Do not email' },
];

const COLUMNS: readonly Column<ContactListItem>[] = [
  {
    key: 'who',
    header: 'Name',
    cell: (c) => (
      <span class="cell-main">
        <strong class="truncate">{c.name ?? c.email}</strong>
        <span class="cell-sub truncate">{c.name ? c.email : c.company ?? ''}</span>
      </span>
    ),
  },
  { key: 'company', header: 'Company', cell: (c) => c.company ?? <span class="subtle">None</span>, hideOnPhone: true },
  { key: 'group', header: 'Group', cell: (c) => c.segmentLabel },
  { key: 'standing', header: 'Standing', cell: (c) => <StandingChip standing={c.standing} /> },
  { key: 'emailed', header: 'Last emailed', cell: (c) => (c.lastEmailedAt ? formatDate(c.lastEmailedAt) : <span class="subtle">Never</span>), hideOnPhone: true },
];

export default function Page(_props: { params: Record<string, string> }) {
  const canEdit = useCan('approver');
  const isOwner = useCan('owner');
  const settings = useApi('GET /api/settings');
  const segments = settings.data?.company.segments ?? [];
  const [filter, setFilter] = useState<ContactFilter>('all');
  const [segment, setSegment] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState<ContactsPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [adding, setAdding] = useState(false);

  // Searching waits for a pause in typing so each key press does not ask the server.
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(q.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [q]);

  const params = { filter, ...(query ? { q: query } : {}), ...(segment ? { segment } : {}) };
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    api('GET /api/contacts', { query: params, signal: controller.signal }).then(setPage, (err: unknown) => {
      if (!(err instanceof Error && err.name === 'AbortError')) setError(errorMessage(err));
    });
    return () => controller.abort();
  }, [filter, query, segment]);

  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setMore(true);
    try {
      const next = await api('GET /api/contacts', { query: { ...params, cursor: page.nextCursor } });
      setPage({ ...next, items: [...page.items, ...next.items] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setMore(false);
    }
  };

  const counts = page?.counts;
  const noneAtAll = counts?.all === 0;
  const exportHref = `/api/contacts/export${queryString({ filter, ...(segment ? { segment } : {}) })}`;

  return (
    <>
      <PageHeader
        title="Contacts"
        description="Only people who can be emailed ever get an email. Everyone else is kept, never emailed."
        actions={
          canEdit && (
            <>
              {isOwner && !noneAtAll && (
                <a class="btn btn-quiet" href={exportHref} download>
                  Download
                </a>
              )}
              <Button variant="secondary" icon="upload" href="/contacts/import">
                Import
              </Button>
              <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>
                Add a contact
              </Button>
            </>
          )
        }
      />
      {error && (
        <Banner tone="problem" inline>
          {error}
        </Banner>
      )}
      {noneAtAll && !query && !segment && filter === 'all' ? (
        <EmptyState
          icon="users"
          title="No contacts yet"
          actions={
            canEdit && (
              <>
                <Button variant="primary" icon="upload" href="/contacts/import">
                  Import a spreadsheet
                </Button>
                <Button variant="secondary" icon="plus" onClick={() => setAdding(true)}>
                  Add a contact
                </Button>
              </>
            )
          }
        >
          Import the people who agreed to hear from you, from a spreadsheet or one by one.
        </EmptyState>
      ) : (
        <>
          <Tabs label="Filter contacts" value={filter} items={TABS.map((t) => ({ ...t, count: counts?.[t.value] }))} onValue={setFilter} />
          <div class="toolbar" style={{ marginTop: 'var(--s4)' }}>
            <TextField class="grow" label="Search" type="search" icon="search" search placeholder="Name, email or company" value={q} onValue={setQ} />
            {segments.length > 1 && <Select label="Group" value={segment} options={[{ value: '', label: 'All groups' }, ...segments.map((s) => ({ value: s.id, label: s.label }))]} onValue={setSegment} />}
          </div>
          {!page ? (
            <Skeleton lines={8} label="Loading contacts" />
          ) : page.items.length === 0 ? (
            <EmptyState icon="search" title="Nobody matches" actions={<Button variant="secondary" onClick={() => { setQ(''); setSegment(''); setFilter('all'); }}>Show everyone</Button>}>
              Try another name, or clear the filters.
            </EmptyState>
          ) : (
            <>
              <DataTable label="Contacts" columns={COLUMNS} rows={page.items} rowKey={(c) => c.id} rowHref={(c) => `/contacts/${c.id}`} />
              <Pagination hasMore={Boolean(page.nextCursor)} loading={more} onMore={() => void loadMore()} label="Show more contacts" />
            </>
          )}
        </>
      )}
      {adding && <AddContactModal segments={segments} onClose={() => setAdding(false)} onAdded={(d) => navigate(`/contacts/${d.contact.id}`)} />}
    </>
  );
}
