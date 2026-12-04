/** Find features on my website: the discovery panel on its own page. */
import { Card, PageHeader, useToast } from '../components/index.js';
import { count } from '../lib/format.js';
import { useApi } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';
import { DiscoverPanel } from './features/DiscoverPanel.js';

export default function Page(_props: { params: Record<string, string> }) {
  const settings = useApi('GET /api/settings');
  const toast = useToast();
  return (
    <>
      <PageHeader title="Find features on my website" back={{ href: '/features', label: 'Features' }} description="We suggest; you choose. Pictures are only used once you confirm you may." />
      <Card>
        <DiscoverPanel
          owner={settings.data?.company.companyName ?? ''}
          onSaved={(all) => {
            toast.good(`Saved. You now have ${count(all.length, 'feature')}.`);
            navigate('/features');
          }}
        />
      </Card>
    </>
  );
}
