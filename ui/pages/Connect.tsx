/**
 * Connect to Claude. Stub page (owner: claude-connect); the owner replaces the body and keeps the default export.
 */
import { EmptyState, PageHeader } from '../components/index.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Connect to Claude" description="Ask Claude about your outreach from your phone or computer." />
      <EmptyState icon="plug" title="Coming soon">
        This page is being built. Everything else keeps working in the meantime.
      </EmptyState>
    </>
  );
}
