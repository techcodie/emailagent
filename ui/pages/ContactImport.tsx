/** Import contacts: the import wizard on its own page. */
import { Card, PageHeader } from '../components/index.js';
import { navigate } from '../lib/router.js';
import { ImportWizard } from './contacts/ImportWizard.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Import contacts" back={{ href: '/contacts', label: 'Contacts' }} description="Bring in a spreadsheet of people. Only those who agreed to hear from you are ever emailed." />
      <Card>
        <ImportWizard onDone={() => navigate('/contacts')} />
      </Card>
    </>
  );
}
