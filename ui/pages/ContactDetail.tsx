/**
 * Contact. Stub page (owner: setup-settings); the owner replaces the body and keeps the default export.
 */
import { EmptyState, PageHeader } from '../components/index.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Contact" description="Details, consent and history." />
      <EmptyState icon="user" title="Coming soon">
        This page is being built. Everything else keeps working in the meantime.
      </EmptyState>
    </>
  );
}
