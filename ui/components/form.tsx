/** Form controls. Every control has a visible label (or an aria-label) and shows its error in words. */
import type { ComponentChildren } from 'preact';
import { useId, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon, type IconName } from './Icon.js';

export interface FieldProps {
  label: string;
  /** Short help under the label, e.g. "Where do I find this?". */
  help?: ComponentChildren;
  error?: string | null;
  optional?: boolean;
  /** Renders the control; receives the ids to wire up label, help and error. */
  children: (ids: { id: string; describedBy: string | undefined; invalid: boolean }) => ComponentChildren;
  class?: string;
}

export function Field({ label, help, error, optional, children, class: extra }: FieldProps) {
  const id = useId();
  const helpId = help ? `${id}-help` : '';
  const errorId = error ? `${id}-error` : '';
  const describedBy = [helpId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div class={`field ${extra ?? ''}`}>
      <label class="field-label" for={id}>
        {label}
        {optional && <span class="optional">(optional)</span>}
      </label>
      {help && (
        <div class="field-help" id={helpId}>
          {help}
        </div>
      )}
      {children({ id, describedBy, invalid: Boolean(error) })}
      {error && (
        <div class="field-error" id={errorId}>
          <Icon name="alert" size="sm" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}

interface TextInputBase {
  label: string;
  value: string;
  onValue: (value: string) => void;
  help?: ComponentChildren;
  error?: string | null;
  optional?: boolean;
  placeholder?: string;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  name?: string;
  autoFocus?: boolean;
  class?: string;
}

export interface TextFieldProps extends TextInputBase {
  type?: 'text' | 'email' | 'password' | 'url' | 'tel' | 'search' | 'number' | 'time' | 'date';
  autoComplete?: string;
  inputMode?: 'text' | 'email' | 'numeric' | 'decimal' | 'tel' | 'url' | 'search';
  icon?: IconName;
  maxLength?: number;
  min?: number;
  max?: number;
  /** Marks the field for the "/" search shortcut. */
  search?: boolean;
}

export function TextField(props: TextFieldProps) {
  return (
    <Field label={props.label} help={props.help} error={props.error} optional={props.optional} class={props.class}>
      {({ id, describedBy, invalid }) => {
        const input = (
          <input
            id={id}
            class="input"
            // Preact types each input type separately; every type listed in TextFieldProps takes these attributes.
            {...({ type: props.type ?? 'text' } as { type: 'text' })}
            name={props.name}
            value={props.value}
            placeholder={props.placeholder}
            disabled={props.disabled}
            readOnly={props.readOnly}
            required={props.required}
            autoComplete={props.autoComplete}
            inputMode={props.inputMode}
            maxLength={props.maxLength}
            min={props.min}
            max={props.max}
            autoFocus={props.autoFocus}
            data-search={props.search ? 'true' : undefined}
            aria-invalid={invalid ? 'true' : undefined}
            aria-describedby={describedBy}
            onInput={(e) => props.onValue(e.currentTarget.value)}
          />
        );
        return props.icon ? (
          <div class="input-wrap">
            <Icon name={props.icon} size="sm" />
            {input}
          </div>
        ) : (
          input
        );
      }}
    </Field>
  );
}

export interface TextAreaProps extends TextInputBase {
  /** Starting height in lines; it grows with the text. */
  rows?: number;
  maxLength?: number;
}

/** A text box that grows with its text, so long replies never hide behind a scroll bar. */
export function TextArea(props: TextAreaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [props.value]);
  return (
    <Field label={props.label} help={props.help} error={props.error} optional={props.optional} class={props.class}>
      {({ id, describedBy, invalid }) => (
        <textarea
          ref={ref}
          id={id}
          class="textarea"
          name={props.name}
          rows={props.rows ?? 3}
          value={props.value}
          placeholder={props.placeholder}
          disabled={props.disabled}
          readOnly={props.readOnly}
          required={props.required}
          maxLength={props.maxLength}
          autoFocus={props.autoFocus}
          aria-invalid={invalid ? 'true' : undefined}
          aria-describedby={describedBy}
          onInput={(e) => props.onValue(e.currentTarget.value)}
        />
      )}
    </Field>
  );
}

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string = string> {
  label: string;
  value: T;
  options: readonly SelectOption<T>[];
  onValue: (value: T) => void;
  help?: ComponentChildren;
  error?: string | null;
  disabled?: boolean;
  optional?: boolean;
  class?: string;
}

export function Select<T extends string = string>(props: SelectProps<T>) {
  return (
    <Field label={props.label} help={props.help} error={props.error} optional={props.optional} class={props.class}>
      {({ id, describedBy, invalid }) => (
        <select
          id={id}
          class="select"
          value={props.value}
          disabled={props.disabled}
          aria-invalid={invalid ? 'true' : undefined}
          aria-describedby={describedBy}
          onChange={(e) => props.onValue(e.currentTarget.value as T)}
        >
          {props.options.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export interface CheckboxProps {
  label: ComponentChildren;
  checked: boolean;
  onChecked: (checked: boolean) => void;
  help?: ComponentChildren;
  disabled?: boolean;
  class?: string;
}

export function Checkbox(props: CheckboxProps) {
  return (
    <label class={`check ${props.class ?? ''}`}>
      <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChecked(e.currentTarget.checked)} />
      <span class="check-text">
        <span>{props.label}</span>
        {props.help && <span class="field-help">{props.help}</span>}
      </span>
    </label>
  );
}

export interface SwitchProps {
  label: ComponentChildren;
  checked: boolean;
  onChecked: (checked: boolean) => void;
  help?: ComponentChildren;
  disabled?: boolean;
  /** Hides the words visually (they stay for screen readers), e.g. a "Live" switch on a card. */
  hideLabel?: boolean;
  class?: string;
}

export function Switch(props: SwitchProps) {
  return (
    <label class={`switch ${props.class ?? ''}`}>
      <input type="checkbox" role="switch" checked={props.checked} disabled={props.disabled} aria-checked={props.checked} onChange={(e) => props.onChecked(e.currentTarget.checked)} />
      <span class={props.hideLabel ? 'visually-hidden' : 'check-text'}>
        <span>{props.label}</span>
        {props.help && <span class="field-help">{props.help}</span>}
      </span>
    </label>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: IconName;
}

/** A small choice between 2-4 options, e.g. Desktop / Phone, Light / Dark / System. */
export function SegmentedControl<T extends string>(props: { label: string; value: T; options: readonly SegmentedOption<T>[]; onValue: (value: T) => void; class?: string }) {
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const index = props.options.findIndex((o) => o.value === props.value);
    const next = props.options[(index + (event.key === 'ArrowRight' ? 1 : -1) + props.options.length) % props.options.length];
    if (next) props.onValue(next.value);
    const group = event.currentTarget as HTMLElement;
    window.requestAnimationFrame(() => group.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
  };
  return (
    <div class={`segmented ${props.class ?? ''}`} role="radiogroup" aria-label={props.label} onKeyDown={onKey}>
      {props.options.map((o) => {
        const selected = o.value === props.value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={selected} tabIndex={selected ? 0 : -1} onClick={() => props.onValue(o.value)}>
            {o.icon && <Icon name={o.icon} size="sm" />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
