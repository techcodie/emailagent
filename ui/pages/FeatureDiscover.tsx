/**
 * Find features on my website. Stub page (owner: setup-settings); the owner replaces the body and keeps the default export.
 */
import { EmptyState, PageHeader } from '../components/index.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Find features on my website" description="We read your website and suggest features to write about." />
      <EmptyState icon="search" title="Coming soon">
        This page is being built. Everything else keeps working in the meantime.
      </EmptyState>
    </>
  );
}
