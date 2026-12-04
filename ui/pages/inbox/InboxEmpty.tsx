/** Empty states always say what to do next. */
import type { InboxFilter, MailboxStatus } from '../../../src/api/contract.js';
import { Button, EmptyState } from '../../components/index.js';
import { useCan } from '../../lib/session.js';

export function InboxEmpty(props: { filter: InboxFilter; searching: boolean; mailbox: MailboxStatus | null; total: number }) {
  const isOwner = useCan('owner');
  if (props.searching) {
    return (
      <EmptyState icon="search" title="Nothing matches that search">
        Try a first name, a word from the subject, or clear the search box.
      </EmptyState>
    );
  }
  if (props.mailbox?.mode === 'off' && props.total === 0) {
    return (
      <EmptyState
        icon="plug"
        title="Connect your email account"
        actions={isOwner ? <Button variant="primary" href="/settings/email">Open Email account</Button> : undefined}
      >
        Connect your email account so replies show up here. Then you never need your mail app for this work.
      </EmptyState>
    );
  }
  if (props.filter === 'needs_reply') {
    return (
      <EmptyState icon="check-circle" title="You're all caught up">
        Nothing needs a reply right now. New replies appear here within two minutes, with a suggested answer.
      </EmptyState>
    );
  }
  if (props.filter === 'interested') {
    return (
      <EmptyState icon="sparkles" title="No interested replies yet">
        When someone says they are interested or wants a call, they show up here first.
      </EmptyState>
    );
  }
  if (props.filter === 'done') {
    return (
      <EmptyState icon="archive" title="Nothing marked done yet">
        Press Mark done on a conversation when it needs nothing more from you.
      </EmptyState>
    );
  }
  return (
    <EmptyState icon="inbox" title="No replies yet">
      Replies to your weekly emails will show up here, each with a short summary and a suggested answer.
    </EmptyState>
  );
}
