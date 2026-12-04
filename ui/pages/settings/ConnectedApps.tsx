/**
 * Settings › Connected apps: every Claude connection someone allowed, who allowed it and when it was
 * last used. The owner can remove one; it stops working at once (its tokens are deleted).
 */
import { useState } from 'preact/hooks';
import type { ConnectedApp } from '../../../src/api/contract.js';
import { Button, Card, ConfirmDialog, EmptyState, Icon, List, ListRow, Skeleton, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { formatDate, formatRelative } from '../../lib/format.js';
import { useApi } from '../../lib/hooks.js';
import { useCan } from '../../lib/session.js';
import '../connect/connect.css';

export default function Section() {
  const { data, error, reload, setData } = useApi('GET /api/connect');
  const isOwner = useCan('owner');
  const toast = useToast();
  const [removing, setRemoving] = useState<ConnectedApp | null>(null);

  const remove = async (app: ConnectedApp) => {
    const view = await api('DELETE /api/connect/apps/:id', { params: { id: app.id } });
    setData(view);
    setRemoving(null);
    toast.good(`${app.clientName} was removed. It can no longer use your outreach app.`);
  };

  return (
    <Card
      title="Connected apps"
      actions={
        <Button size="sm" variant="secondary" icon="plug" href="/connect">
          Connect to Claude
        </Button>
      }
    >
      {error && !data ? (
        <EmptyState icon="alert" title="This list could not load" actions={<Button onClick={() => void reload()}>Try again</Button>}>
          {error.message}
        </EmptyState>
      ) : !data ? (
        <Skeleton lines={3} />
      ) : data.apps.length === 0 ? (
        <EmptyState icon="plug" title="No apps connected yet" actions={<Button variant="primary" href="/connect">Connect to Claude</Button>}>
          Connect Claude to ask about your weekly emails and replies from your phone or computer.
        </EmptyState>
      ) : (
        <div class="stack">
          <p class="muted">
            Each app acts for the person who allowed it, with their role. Apps can never approve an email, switch sending back on or change
            settings.
          </p>
          <List label="Connected apps">
            {data.apps.map((app) => (
              <ListRow
                key={app.id}
                leading={<Icon name="claude" />}
                title={app.clientName}
                subtitle={
                  <span class="apps-row-meta">
                    Allowed by {app.userName} on {formatDate(app.createdAt)} · {app.lastUsedAt ? `last used ${formatRelative(app.lastUsedAt)}` : 'not used yet'}
                  </span>
                }
                trailing={
                  isOwner ? (
                    <Button size="sm" variant="quiet" icon="trash" onClick={() => setRemoving(app)} aria-label={`Remove ${app.clientName}`}>
                      Remove
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </List>
        </div>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.clientName}?`}
          message="It stops working at once. To use Claude again, connect it again from Claude."
          confirmLabel="Remove"
          tone="danger"
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(null)}
        />
      )}
    </Card>
  );
}
