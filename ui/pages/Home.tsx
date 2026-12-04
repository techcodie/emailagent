/**
 * Home: a greeting, "This week" with the one next step, the numbers, everything that happened
 * (newest first) and the health of sending. Refreshes itself every minute while open.
 */
import type { Overview } from '../../src/api/contract.js';
import { Banner, Button, Card, EmptyState, Skeleton, Timeline } from '../components/index.js';
import { getTimeZone } from '../lib/format.js';
import { useApi, useDocumentTitle, usePoll } from '../lib/hooks.js';
import { useSession } from '../lib/session.js';
import { HealthCard } from './home/HealthCard.js';
import './home/home.css';
import { NumbersCard } from './home/NumbersCard.js';
import { ThisWeekCard } from './home/ThisWeekCard.js';

function greeting(now: Date, name: string | undefined): { hello: string; day: string } {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: getTimeZone() }).format(now));
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const first = name?.trim().split(/\s+/)[0];
  const day = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: getTimeZone() }).format(now);
  return { hello: first ? `${part}, ${first}` : part, day };
}

function OfflineNotices(props: { offline: { ai: boolean; mail: boolean }; demo: boolean }) {
  if (props.demo) return null;
  return (
    <>
      {props.offline.mail && (
        <Banner tone="info" inline actions={<Button size="sm" variant="secondary" href="/settings/email">Connect email</Button>}>
          Emails are saved as files for now, so nothing really goes out. Connect your email account when you are ready.
        </Banner>
      )}
      {props.offline.ai && (
        <Banner tone="info" inline actions={<Button size="sm" variant="secondary" href="/settings/claude">Add Claude</Button>}>
          Claude is off, so drafts use the simple writer and replies get template answers.
        </Banner>
      )}
    </>
  );
}

function RepliesNudge(props: { count: number; aiOff: boolean }) {
  if (props.count === 0) return null;
  return (
    <Card class="home-span">
      <div class="row-between">
        <div class="reply-nudge">
          <span class="reply-nudge-count">{props.count}</span>
          <div>
            <strong>{props.count === 1 ? 'One reply needs an answer' : `${props.count} replies need an answer`}</strong>
            <div class="muted">{props.aiOff ? 'Each has a suggested answer to start from.' : 'Claude has suggested an answer for each.'} Nothing is sent until you press Send.</div>
          </div>
        </div>
        <Button variant="secondary" href="/inbox" iconRight="arrow-right">
          Open inbox
        </Button>
      </div>
    </Card>
  );
}

function UpdatesCard(props: { overview: Overview }) {
  const items = props.overview.updates;
  return (
    <Card
      title="Updates"
      class="updates-card"
      actions={
        <Button variant="quiet" size="sm" href="/updates" iconRight="arrow-right">
          See all
        </Button>
      }
    >
      {items.length === 0 ? (
        <EmptyState icon="bell" title="Nothing has happened yet">
          Everything shows up here as it happens: drafts, approvals, sending and replies.
        </EmptyState>
      ) : (
        <Timeline items={items} />
      )}
    </Card>
  );
}

function HomeSkeleton() {
  return (
    <div class="home-grid" aria-busy="true">
      <Card class="home-span">
        <Skeleton lines={4} label="Loading this week" />
      </Card>
      <Card>
        <Skeleton lines={6} label="Loading updates" />
      </Card>
      <Card>
        <Skeleton lines={5} label="Loading health" />
      </Card>
    </div>
  );
}

export default function Page(_props: { params: Record<string, string> }) {
  const { info } = useSession();
  const overview = useApi('GET /api/overview');
  usePoll(() => overview.reload(), 60_000);
  useDocumentTitle('Home', info?.brand.companyName);
  const { hello, day } = greeting(new Date(), info?.user?.name);
  const data = overview.data;

  return (
    <>
      <header class="page-header">
        <div class="home-greeting grow">
          <h1 id="page-title">{hello}</h1>
          <span class="muted">{day}</span>
        </div>
      </header>
      {overview.error && !data ? (
        <EmptyState icon="alert" title="Home could not load" actions={<Button onClick={() => void overview.reload()}>Try again</Button>}>
          {overview.error.message}
        </EmptyState>
      ) : !data ? (
        <HomeSkeleton />
      ) : (
        <div class="stack-lg">
          {info && <OfflineNotices offline={info.offline} demo={data.demo} />}
          <div class="home-grid">
            <ThisWeekCard week={data.thisWeek} onChanged={() => void overview.reload()} />
            {/* The demo's answers were written as Claude would write them, so it keeps that wording. */}
            <RepliesNudge count={data.inboxNeedsReply} aiOff={Boolean(info?.offline.ai) && !data.demo} />
            <NumbersCard key={data.thisWeek.emailId ?? 'none'} thisEmail={data.numbers.thisEmail} last30Days={data.numbers.last30Days} />
            <UpdatesCard overview={data} />
            <HealthCard health={data.health} onChanged={() => void overview.reload()} />
          </div>
        </div>
      )}
    </>
  );
}
