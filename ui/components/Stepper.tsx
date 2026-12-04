/** Progress through fixed steps ("Draft written → Waiting for your OK → ..."): across on desktop, down on phones. */
import type { ComponentChildren } from 'preact';
import { useIsDesktop } from '../lib/hooks.js';
import { Icon } from './Icon.js';

export interface StepItem {
  id: string;
  label: string;
  note?: ComponentChildren;
}

export interface StepperProps {
  steps: readonly StepItem[];
  /** Index of the current step; earlier steps show as done. */
  current: number;
  /** The current step needs attention (paused, blocked). */
  problem?: boolean;
  /** Every step is done. */
  finished?: boolean;
  label?: string;
  orientation?: 'auto' | 'horizontal' | 'vertical';
}

export function Stepper(props: StepperProps) {
  const desktop = useIsDesktop();
  const vertical = props.orientation === 'vertical' || (props.orientation !== 'horizontal' && !desktop);
  return (
    <ol class={`stepper ${vertical ? 'stepper-vertical' : ''}`} aria-label={props.label ?? 'Progress'}>
      {props.steps.map((step, i) => {
        const done = props.finished || i < props.current;
        const current = !props.finished && i === props.current;
        const state = done ? 'done' : current ? (props.problem ? 'current problem' : 'current') : '';
        return (
          <li key={step.id} class={`stepper-step ${state}`} aria-current={current ? 'step' : undefined}>
            <span class="stepper-mark" aria-hidden="true">
              {done ? <Icon name="check" size="sm" /> : current && props.problem ? '!' : i + 1}
            </span>
            <span class="stepper-text">
              <span class="stepper-label">
                {step.label}
                <span class="visually-hidden">{done ? ' (done)' : current ? ' (now)' : ''}</span>
              </span>
              {step.note && <span class="stepper-note">{step.note}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
