/** The three Connect to Claude steps with drawings, shared by the Connect page and the guide anyone can open. */
import { Button, useToast } from '../../components/index.js';
import { DrawingAllow, DrawingPaste, DrawingSettings } from './Drawings.js';

/** The guide page: opens without signing in, so it can be sent to whoever looks after the website. */
export const GUIDE_PATH = '/connect/guide';

/** Worded as Claude's own menus read today (Customize → Connectors, "+ Add", "Add custom connector"). */
const STEPS = [
  {
    title: 'In Claude, open Customize → Connectors',
    text: 'Use claude.ai or the Claude desktop app. Once added, it works in the Claude phone app too.',
    Drawing: DrawingSettings,
  },
  {
    title: 'Press + Add, then Add custom connector, and paste the address',
    text: 'Press Continue. Call it "Outreach" if you like, leave the other settings as they are, and press Add.',
    Drawing: DrawingPaste,
  },
  {
    title: 'Sign in here and press Allow',
    text: 'Claude opens this app. Sign in if asked, check what Claude may do, and press Allow. If Claude shows a Connect button, press it first.',
    Drawing: DrawingAllow,
  },
] as const;

export function ConnectSteps() {
  return (
    <ol class="connect-steps">
      {STEPS.map((step, i) => (
        <li class="connect-step" key={step.title}>
          <div class="connect-step-body">
            <div class="connect-step-head">
              <span class="connect-step-num" aria-hidden="true">
                {i + 1}
              </span>
              <h3>
                <span class="visually-hidden">Step {i + 1}: </span>
                {step.title}
              </h3>
            </div>
            <p>{step.text}</p>
          </div>
          <step.Drawing />
        </li>
      ))}
    </ol>
  );
}

/** Shares the guide's link (the phone's share sheet when there is one), or copies it. */
export function SendStepsButton(props: { quiet?: boolean }) {
  const toast = useToast();
  const send = async () => {
    const url = `${window.location.origin}${GUIDE_PATH}`;
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'Connect Claude to our outreach app', url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast.good('Link to the guide copied. Paste it into a message.');
    } catch {
      toast.show(`Send this link: ${url}`);
    }
  };
  return (
    <Button size="sm" variant="quiet" icon="send" onClick={() => void send()} class={props.quiet ? 'connect-send' : undefined}>
      Send these steps
    </Button>
  );
}
