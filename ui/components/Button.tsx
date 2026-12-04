import type { ComponentChildren } from 'preact';
import { Link } from '../lib/router.js';
import { Icon, type IconName } from './Icon.js';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

export interface ButtonProps {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  type?: 'button' | 'submit';
  /** Shows a spinner, keeps the width, and blocks double presses. */
  loading?: boolean;
  disabled?: boolean;
  block?: boolean;
  icon?: IconName;
  iconRight?: IconName;
  /** Renders an in-app link styled as a button. */
  href?: string;
  onClick?: (event: MouseEvent) => void;
  title?: string;
  class?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  'aria-expanded'?: boolean;
  'aria-haspopup'?: 'menu' | 'dialog';
  form?: string;
  children?: ComponentChildren;
}

function buttonClass(p: ButtonProps): string {
  return ['btn', `btn-${p.variant ?? 'secondary'}`, p.size && p.size !== 'md' ? `btn-${p.size}` : '', p.block ? 'btn-block' : '', p.loading ? 'btn-loading' : '', p.class ?? '']
    .filter(Boolean)
    .join(' ');
}

export function Button(props: ButtonProps) {
  const { icon, iconRight, loading, children } = props;
  const inner = (
    <>
      {icon && <Icon name={icon} size={props.size === 'sm' ? 'sm' : 'md'} />}
      {children !== undefined && <span>{children}</span>}
      {iconRight && <Icon name={iconRight} size={props.size === 'sm' ? 'sm' : 'md'} />}
      {loading && (
        <span class="btn-spinner" aria-hidden="true">
          <span class="spinner" />
        </span>
      )}
    </>
  );
  if (props.href && !props.disabled) {
    return (
      <Link href={props.href} class={buttonClass(props)} aria-label={props['aria-label']} title={props.title}>
        {inner}
      </Link>
    );
  }
  return (
    <button
      type={props.type ?? 'button'}
      class={buttonClass(props)}
      disabled={props.disabled || loading}
      aria-busy={loading ? 'true' : undefined}
      aria-label={props['aria-label']}
      aria-describedby={props['aria-describedby']}
      aria-expanded={props['aria-expanded']}
      aria-haspopup={props['aria-haspopup']}
      title={props.title}
      form={props.form}
      onClick={props.onClick}
    >
      {inner}
    </button>
  );
}

export interface IconButtonProps {
  icon: IconName;
  /** Required: an icon alone needs words for screen readers and a tooltip. */
  label: string;
  onClick?: (event: MouseEvent) => void;
  size?: 'sm' | 'md';
  pressed?: boolean;
  expanded?: boolean;
  disabled?: boolean;
  class?: string;
  children?: ComponentChildren;
  'aria-haspopup'?: 'menu' | 'dialog';
  'aria-controls'?: string;
}

export function IconButton(props: IconButtonProps) {
  return (
    <button
      type="button"
      class={['icon-btn', props.size === 'sm' ? 'icon-btn-sm' : '', props.class ?? ''].filter(Boolean).join(' ')}
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.pressed}
      aria-expanded={props.expanded}
      aria-haspopup={props['aria-haspopup']}
      aria-controls={props['aria-controls']}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} size={props.size === 'sm' ? 'sm' : 'md'} />
      {props.children}
    </button>
  );
}

export function Spinner(props: { label?: string; class?: string }) {
  return (
    <span class={`row ${props.class ?? ''}`} role="status">
      <span class="spinner" aria-hidden="true" />
      <span class={props.label ? 'muted' : 'visually-hidden'}>{props.label ?? 'Loading'}</span>
    </span>
  );
}
