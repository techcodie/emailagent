/**
 * Inbox. Stub page (owner: inbox); the owner replaces the body and keeps the default export.
 */
import { EmptyState, PageHeader } from '../components/index.js';

export default function Page(_props: { params: Record<string, string> }) {
  return (
    <>
      <PageHeader title="Inbox" description="Replies to your weekly emails, with a suggested answer for each." />
      <EmptyState icon="inbox" title="Coming soon">
        This page is being built. Everything else keeps working in the meantime.
      </EmptyState>
    </>
  );
}
