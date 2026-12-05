/**
 * Features: the parts of the website the weekly emails talk about. Each card says plainly whether
 * it can be picked and, if not, why. Approvers add, change, switch on or off, and remove them.
 */
import { useState } from 'preact/hooks';
import type { FeatureView } from '../../src/api/contract.js';
import { Banner, Button, Card, Chip, ConfirmDialog, EmptyState, Icon, IconButton, PageHeader, Skeleton, Switch, useToast } from '../components/index.js';
import { api, errorMessage } from '../lib/api.js';
import { formatDate } from '../lib/format.js';
import { useApi } from '../lib/hooks.js';
import { useCan } from '../lib/session.js';
import { FeatureModal } from './features/FeatureForm.js';
import './settings/settings.css';

export default function Page(_props: { params: Record<string, string> }) {
  const canEdit = useCan('approver');
  const features = useApi('GET /api/features');
  const settings = useApi('GET /api/settings');
  const toast = useToast();
  const [editing, setEditing] = useState<FeatureView | 'new' | null>(null);
  const [removing, setRemoving] = useState<FeatureView | null>(null);
  const list = features.data;
  const segments = settings.data?.company.segments ?? [];
  const owner = settings.data?.company.companyName ?? '';

  const replace = (f: FeatureView) => features.setData((list ?? []).some((x) => x.id === f.id) ? (list ?? []).map((x) => (x.id === f.id ? f : x)) : [...(list ?? []), f]);
  const setLive = async (f: FeatureView, live: boolean) => {
    try {
      replace(await api('POST /api/features/:id/live', { params: { id: f.id }, body: { live } }));
    } catch (err) {
      toast.problem(errorMessage(err));
    }
  };

  const ready = (list ?? []).filter((f) => f.ready).length;

  return (
    <>
      <PageHeader
        title="Features"
        description="Each weekly email talks about one of these. The pick rotates so nobody hears about the same thing twice in a row."
        actions={
          canEdit && (
            <>
              <Button variant="secondary" icon="search" href="/features/discover">
                Find features on my website
              </Button>
              <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>
                Add a feature
              </Button>
            </>
          )
        }
      />
      {features.error && !list ? (
        <Banner tone="problem" inline actions={<Button size="sm" onClick={() => void features.reload()}>Try again</Button>}>
          {features.error.message}
        </Banner>
      ) : !list ? (
        <Skeleton lines={6} label="Loading features" />
      ) : list.length === 0 ? (
        <EmptyState
          icon="sparkles"
          title="No features yet"
          actions={
            canEdit && (
              <>
                <Button variant="primary" icon="search" href="/features/discover">
                  Find features on my website
                </Button>
                <Button variant="secondary" icon="plus" onClick={() => setEditing('new')}>
                  Add a feature
                </Button>
              </>
            )
          }
        >
          We can read your website and suggest some, or you can add them by hand.
        </EmptyState>
      ) : (
        <div class="stack">
          {ready === 0 && (
            <Banner tone="attention" inline>
              No feature can be picked yet. A feature needs to be live, with a page and a picture you have the rights to.
            </Banner>
          )}
          <div class="feature-grid">
            {list.map((f) => {
              const image = f.images.find((i) => i.usable) ?? f.images[0];
              return (
                <Card key={f.id} class="feature-card" flush>
                  <div class="feature-media">{image ? <img src={image.preview} alt={image.alt} loading="lazy" /> : <Icon name="image" size="lg" />}</div>
                  <div class="feature-body">
                    <h3>{f.name}</h3>
                    {f.description && <p class="muted" style={{ margin: 0 }}>{f.description}</p>}
                    <div class="row" style={{ flexWrap: 'wrap', gap: 'var(--s2)' }}>
                      {f.ready ? (
                        <Chip tone="good" dot>
                          Ready to be picked
                        </Chip>
                      ) : (
                        <Chip tone="attention" dot title={f.notReadyReason ?? undefined}>
                          {f.live ? 'Not ready' : 'Switched off'}
                        </Chip>
                      )}
                      {f.lastSentAt && <span class="cell-sub">Last in an email {formatDate(f.lastSentAt)}</span>}
                    </div>
                    {!f.ready && f.notReadyReason && f.live && <p class="cell-sub" style={{ margin: 0 }}>{f.notReadyReason}</p>}
                  </div>
                  <div class="feature-foot">
                    {canEdit ? <Switch label="Live" checked={f.live} onChecked={(v) => void setLive(f, v)} /> : <span class="cell-sub">{f.live ? 'Live' : 'Off'}</span>}
                    <div class="row">
                      <a class="btn btn-quiet btn-sm" href={f.url} target="_blank" rel="noopener noreferrer" aria-label={`Open the ${f.name} page`}>
                        <Icon name="external" size="sm" />
                      </a>
                      {canEdit && (
                        <>
                          <IconButton icon="edit" label={`Change ${f.name}`} size="sm" onClick={() => setEditing(f)} />
                          <IconButton icon="trash" label={`Remove ${f.name}`} size="sm" onClick={() => setRemoving(f)} />
                        </>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      )}
      {editing && (
        <FeatureModal
          feature={editing === 'new' ? null : editing}
          segments={segments}
          owner={owner}
          onClose={() => setEditing(null)}
          onSaved={(f) => {
            replace(f);
            setEditing(null);
            toast.good(f.ready ? `${f.name} saved. It can be picked now.` : `${f.name} saved.`);
          }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          message="Emails already sent keep it. It will not be picked again."
          confirmLabel="Remove"
          tone="danger"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            features.setData(await api('DELETE /api/features/:id', { params: { id: removing.id } }));
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}
