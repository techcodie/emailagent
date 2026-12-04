/**
 * Shows an email (ours or an incoming one) in a sandboxed frame: no scripts, no forms, no access
 * to the app. The server adds its own strict rules to what the frame may load.
 */
import { useState } from 'preact/hooks';
import { SegmentedControl } from './form.js';

export function IframePreview(props: {
  title: string;
  /** Builds the address for each size, e.g. (size) => `/api/emails/3/preview?size=${size}`. */
  src: (size: 'desktop' | 'phone') => string;
  /** Hide the Desktop / Phone switch (incoming mail has one size). */
  fixedSize?: 'desktop' | 'phone';
  height?: number;
}) {
  const [size, setSize] = useState<'desktop' | 'phone'>(props.fixedSize ?? 'desktop');
  return (
    <div class={`preview ${size === 'phone' ? 'preview-phone' : ''}`}>
      {!props.fixedSize && (
        <SegmentedControl
          label="Preview size"
          value={size}
          onValue={setSize}
          options={[
            { value: 'desktop', label: 'Desktop', icon: 'monitor' },
            { value: 'phone', label: 'Phone', icon: 'phone' },
          ]}
        />
      )}
      <div class="preview-stage">
        <iframe
          class="preview-frame"
          title={`${props.title} (${size === 'phone' ? 'phone' : 'desktop'} preview)`}
          src={props.src(size)}
          sandbox=""
          referrerpolicy="no-referrer"
          loading="lazy"
          style={props.height ? { height: `${props.height}px` } : undefined}
        />
      </div>
    </div>
  );
}
