/**
 * Emails. Stub page (owner: home-emails); the owner replaces the body and keeps the default export.
 */
import { EmptyState, PageHeader } from '../components/index.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Emails" description="Every weekly email, with its status and numbers." />
      <EmptyState icon="mail" title="Coming soon">
        This page is being built. Everything else keeps working in the meantime.
      </EmptyState>
    </>
  );
}
