/**
 * Dialogs. Focus moves into the dialog, Tab stays inside it, Esc closes it, and focus returns to
 * the button that opened it. On phones the dialog rises from the bottom as a sheet.
 */
import type { ComponentChildren } from 'preact';
import { createPortal } from 'preact/compat';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { errorMessage } from '../lib/api.js';
import { Button } from './Button.js';
import { IconButton } from './Button.js';
import { Banner } from './feedback.js';
import { TextArea } from './form.js';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

/** Keeps keyboard focus inside `container` while it is open, and gives it back on close. */
export function useFocusTrap(container: { current: HTMLElement | null }, onEscape: () => void): void {
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = container.current;
    const first = el?.querySelector<HTMLElement>('[autofocus], [data-autofocus]') ?? el?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? el)?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        escape.current();
        return;
      }
      if (event.key !== 'Tab' || !container.current) return;
      const items = [...container.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement);
      if (items.length === 0) return;
      const firstItem = items[0] as HTMLElement;
      const lastItem = items[items.length - 1] as HTMLElement;
      if (event.shiftKey && document.activeElement === firstItem) {
        event.preventDefault();
        lastItem.focus();
      } else if (!event.shiftKey && document.activeElement === lastItem) {
        event.preventDefault();
        firstItem.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
      opener?.focus();
    };
  }, [container]);
}

export interface ModalProps {
  title: string;
  description?: ComponentChildren;
  onClose: () => void;
  children?: ComponentChildren;
  footer?: ComponentChildren;
  wide?: boolean;
  /** Clicking outside closes it unless the dialog holds unsaved input. */
  dismissOnOverlay?: boolean;
}

export function Modal(props: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  useFocusTrap(ref, props.onClose);
  return createPortal(
    <div
      class="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && props.dismissOnOverlay !== false) props.onClose();
      }}
    >
      <div ref={ref} class={`modal ${props.wide ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={props.description ? descId : undefined} tabIndex={-1}>
        <div class="modal-head">
          <div>
            <h2 id={titleId}>{props.title}</h2>
            {props.description && <p id={descId}>{props.description}</p>}
          </div>
          <IconButton icon="x" label="Close" size="sm" onClick={props.onClose} />
        </div>
        {props.children && <div class="modal-body">{props.children}</div>}
        {props.footer && <div class="modal-foot">{props.footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export interface ConfirmDialogProps {
  title: string;
  message?: ComponentChildren;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'primary' | 'danger';
  /** Asks for a note before confirming, e.g. "Why are you resuming?". */
  note?: { label: string; required: boolean; help?: string; placeholder?: string };
  /** Runs the action; an error stays in the dialog so the person can try again. */
  onConfirm: (note: string) => Promise<void> | void;
  onClose: () => void;
}

export function ConfirmDialog(props: ConfirmDialogProps) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const noteMissing = Boolean(props.note?.required) && note.trim().length === 0;
  const confirm = async () => {
    if (noteMissing) {
      setError('Please write a short note first.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm(note.trim());
      props.onClose();
    } catch (err) {
      setError(errorMessage(err) || 'That did not work. Please try again.');
      setBusy(false);
    }
  };
  return (
    <Modal
      title={props.title}
      description={props.message}
      onClose={props.onClose}
      dismissOnOverlay={!busy && note.length === 0}
      footer={
        <>
          <Button variant="quiet" onClick={props.onClose} disabled={busy}>
            {props.cancelLabel ?? 'Cancel'}
          </Button>
          <Button variant={props.tone === 'danger' ? 'danger' : 'primary'} loading={busy} onClick={() => void confirm()}>
            {props.confirmLabel}
          </Button>
        </>
      }
    >
      {props.note && (
        <TextArea label={props.note.label} optional={!props.note.required} help={props.note.help} placeholder={props.note.placeholder} value={note} onValue={setNote} rows={3} autoFocus />
      )}
      {error && (
        <Banner tone="problem" inline>
          {error}
        </Banner>
      )}
    </Modal>
  );
}
