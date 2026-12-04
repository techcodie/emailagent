/** Settings section: Company. Name, website, legal footer, brand colour, logo and groups. */
import { Card, Skeleton, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { useCan, useSession } from '../../lib/session.js';
import { useSettingsView } from './context.js';
import { CompanyForm, LogoField } from './forms.js';

export default function Section() {
  const { view, setView, reload } = useSettingsView();
  const { refresh } = useSession();
  const toast = useToast();
  const canEdit = useCan('owner');
  if (!view) return <Skeleton lines={6} label="Loading company settings" />;
  return (
    <Card title="Company">
      <CompanyForm
        key={view.company.companyName}
        initial={view.company}
        submitLabel="Save company details"
        logo={canEdit ? <LogoField logoUrl={view.company.logoUrl} onChanged={() => void reload().then(refresh)} /> : undefined}
        onSave={async (body) => {
          setView(await api('PUT /api/settings/company', { body }));
          await refresh();
          toast.good('Company details saved.');
        }}
      />
    </Card>
  );
}
