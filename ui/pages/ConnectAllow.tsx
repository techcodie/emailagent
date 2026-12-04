/**
 * Allow Claude. Stub page (owner: claude-connect); the owner replaces the body and keeps the default export.
 */
import { EmptyState, PageHeader } from '../components/index.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Allow Claude" description="Choose whether Claude may use your outreach app." />
      <EmptyState icon="shield" title="Coming soon">
        This page is being built. Everything else keeps working in the meantime.
      </EmptyState>
    </>
  );
}
