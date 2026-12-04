/**
 * Simple drawings for the three steps of "Connect to Claude": a window with a settings list, a box
 * with the pasted address, and a consent card with Allow. Colours come from CSS classes (so light
 * and dark both work); the drawings are decoration, so screen readers skip them.
 */
import type { ComponentChildren } from 'preact';

function Frame(props: { children: ComponentChildren }) {
  return (
    <svg class="connect-drawing" viewBox="0 0 240 150" aria-hidden="true" focusable="false">
      <rect class="d-window" x="8" y="8" width="224" height="134" rx="12" />
      <rect class="d-bar" x="8" y="8" width="224" height="22" rx="12" />
      <rect class="d-bar" x="8" y="20" width="224" height="10" />
      <circle class="d-dot" cx="24" cy="19" r="3.5" />
      <circle class="d-dot" cx="36" cy="19" r="3.5" />
      <circle class="d-dot" cx="48" cy="19" r="3.5" />
      {props.children}
    </svg>
  );
}

/** Step 1: Settings, with "Connectors" picked in the side list. */
export function DrawingSettings() {
  return (
    <Frame>
      <rect class="d-side" x="8" y="30" width="72" height="112" />
      <rect class="d-line" x="18" y="44" width="46" height="7" rx="3.5" />
      <rect class="d-line" x="18" y="60" width="38" height="7" rx="3.5" />
      <rect class="d-pick" x="14" y="72" width="60" height="17" rx="6" />
      <rect class="d-pick-text" x="20" y="77" width="40" height="7" rx="3.5" />
      <rect class="d-line" x="18" y="98" width="42" height="7" rx="3.5" />
      <rect class="d-line" x="18" y="114" width="34" height="7" rx="3.5" />
      <rect class="d-strong" x="96" y="44" width="80" height="9" rx="4.5" />
      <rect class="d-card" x="96" y="62" width="122" height="30" rx="8" />
      <circle class="d-accent" cx="111" cy="77" r="7" />
      <rect class="d-line" x="124" y="73" width="70" height="7" rx="3.5" />
      <rect class="d-card" x="96" y="100" width="122" height="30" rx="8" />
      <circle class="d-muted" cx="111" cy="115" r="7" />
      <rect class="d-line" x="124" y="111" width="56" height="7" rx="3.5" />
    </Frame>
  );
}

/** Step 2: "Add custom connector" with the address pasted in. */
export function DrawingPaste() {
  return (
    <Frame>
      <rect class="d-strong" x="28" y="44" width="110" height="9" rx="4.5" />
      <rect class="d-line" x="28" y="62" width="150" height="7" rx="3.5" />
      <rect class="d-field" x="28" y="80" width="184" height="26" rx="7" />
      <rect class="d-accent" x="38" y="89" width="118" height="8" rx="4" />
      <rect class="d-caret" x="160" y="86" width="2" height="14" rx="1" />
      <rect class="d-button" x="150" y="116" width="62" height="18" rx="6" />
      <rect class="d-button-text" x="164" y="122" width="34" height="6" rx="3" />
    </Frame>
  );
}

/** Step 3: this app's consent card, with Allow. */
export function DrawingAllow() {
  return (
    <Frame>
      <rect class="d-card" x="52" y="40" width="136" height="94" rx="10" />
      <circle class="d-accent" cx="120" cy="58" r="9" />
      <path class="d-check" d="M115.5 58.2l3.2 3.2 6-6.4" />
      <rect class="d-strong" x="80" y="74" width="80" height="8" rx="4" />
      <rect class="d-line" x="70" y="89" width="100" height="6" rx="3" />
      <rect class="d-line" x="78" y="100" width="84" height="6" rx="3" />
      <rect class="d-button" x="122" y="113" width="52" height="15" rx="5" />
      <rect class="d-button-text" x="134" y="118" width="28" height="5" rx="2.5" />
      <rect class="d-ghost" x="66" y="113" width="50" height="15" rx="5" />
    </Frame>
  );
}
