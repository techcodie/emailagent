/** A value with a Copy button that says "Copied" for a moment. Used for links and addresses. */
import { useEffect, useState } from 'preact/hooks';
import { Button } from './Button.js';

export function CopyField(props: { value: string; label: string; onCopied?: () => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.value);
    } catch {
      // Older browsers and plain http: select the text so the person can copy it themselves.
      const range = document.createRange();
      const node = document.getElementById(`copy-${props.label}`);
      if (!node) return;
      range.selectNodeContents(node);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      return;
    }
    setCopied(true);
    props.onCopied?.();
  };
  return (
    <div class="copy-field" role="group" aria-label={props.label}>
      <code id={`copy-${props.label}`}>{props.value}</code>
      <Button variant="secondary" size="sm" icon={copied ? 'check' : 'copy'} onClick={() => void copy()} aria-label={copied ? `${props.label} copied` : `Copy ${props.label}`}>
        {copied ? 'Copied' : 'Copy'}
      </Button>
      <span class="visually-hidden" aria-live="polite">
        {copied ? 'Copied' : ''}
      </span>
    </div>
  );
}
