/** Settings section: Email account. Provider presets, sending and inbox servers, and the test buttons. */
import { Banner, Card, Skeleton, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { useSession } from '../../lib/session.js';
import { useSettingsView } from './context.js';
import { EmailForm } from './forms.js';

export default function Section() {
  const { view, setView } = useSettingsView();
  const { info, refresh } = useSession();
  const toast = useToast();
  if (!view) return <Skeleton lines={6} label="Loading email account" />;
  return (
    <Card title="Email account">
      <div class="stack-lg">
        {info?.demo && (
          <Banner tone="info" inline>
            Demo data is loaded, so emails stay as files until you remove it.
          </Banner>
        )}
        <EmailForm
          initial={view.email}
          submitLabel="Save email account"
          onSave={async (body) => {
            setView(await api('PUT /api/settings/email', { body }));
            await refresh();
          }}
          onSaved={() => toast.good('Email account saved.')}
        />
      </div>
    </Card>
  );
}
