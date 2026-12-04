/** Settings section: Claude. The key (shown only as "Saved, ends in 4f2a"), its status and this month's cost. */
import { Card, Skeleton, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { useSession } from '../../lib/session.js';
import { useSettingsView } from './context.js';
import { ClaudeForm } from './forms.js';

export default function Section() {
  const { view, setView } = useSettingsView();
  const { refresh } = useSession();
  const toast = useToast();
  if (!view) return <Skeleton lines={5} label="Loading Claude settings" />;
  return (
    <Card title="Claude">
      <ClaudeForm
        key={`${view.claude.mode}-${view.claude.key.endsWith ?? ''}-${view.claude.status}`}
        initial={view.claude}
        showCost
        submitLabel="Save"
        onSave={async (body) => {
          setView(await api('PUT /api/settings/claude', { body }));
          await refresh();
          toast.good(body.mode === 'claude' ? 'Claude is switched on.' : 'Claude is switched off. Templates are used instead.');
        }}
      />
    </Card>
  );
}
