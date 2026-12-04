/**
 * Import contacts. Stub page (owner: setup-settings); the owner replaces the body and keeps the default export.
 */
import { EmptyState, PageHeader } from '../components/index.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Import contacts" description="Bring in a spreadsheet of contacts who agreed to hear from you." />
      <EmptyState icon="upload" title="Coming soon">
        This page is being built. Everything else keeps working in the meantime.
      </EmptyState>
    </>
  );
}
