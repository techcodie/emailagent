/**
 * Add or change a feature by hand. A picture is only used in an email when its rights are
 * confirmed, it is not AI-made, and anyone shown has given written OK; the form says so plainly.
 */
import { useState } from 'preact/hooks';
import type { FeatureImageInput, FeatureInput, FeatureView, ImageRights, SegmentView } from '../../../src/api/contract.js';
import { Button, Checkbox, IconButton, Modal, Select, Switch, TextArea, TextField } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { FormError, useSaving } from '../settings/forms.js';

const RIGHTS: Array<{ value: ImageRights; label: string }> = [
  { value: 'owned', label: 'We own it' },
  { value: 'licensed', label: 'We have a licence' },
  { value: 'unconfirmed', label: 'Not sure yet (never used)' },
];

const PRIORITIES: Array<{ value: '1' | '2' | '3'; label: string }> = [
  { value: '1', label: 'High: pick it often' },
  { value: '2', label: 'Normal' },
  { value: '3', label: 'Low: pick it rarely' },
];

function inputOf(f: FeatureView | null): FeatureInput {
  if (!f) return { name: '', url: '', description: '', audience: [], priority: 2, live: true, images: [] };
  return {
    name: f.name,
    url: f.url,
    description: f.description ?? '',
    audience: f.audience,
    priority: f.priority,
    live: f.live,
    images: f.images.map((i) => ({ id: i.id, url: i.url, alt: i.alt, owner: i.owner, rights: i.rights, showsPeople: i.showsPeople, peopleRelease: i.peopleRelease, aiMade: i.aiMade })),
  };
}

function previewOf(f: FeatureView | null, url: string): string | undefined {
  return f?.images.find((saved) => saved.url === url)?.preview;
}

export function FeatureModal(props: { feature: FeatureView | null; segments: SegmentView[]; owner: string; onClose: () => void; onSaved: (f: FeatureView) => void }) {
  const [form, setForm] = useState<FeatureInput>(() => inputOf(props.feature));
  const saving = useSaving();
  const set = (patch: Partial<FeatureInput>) => setForm({ ...form, ...patch });
  const setImage = (i: number, patch: Partial<FeatureImageInput>) => set({ images: form.images.map((img, j) => (j === i ? { ...img, ...patch } : img)) });

  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(async () => {
      const body = { ...form, name: form.name.trim(), url: form.url.trim(), description: form.description?.trim() || null };
      const saved = props.feature ? await api('PATCH /api/features/:id', { params: { id: props.feature.id }, body }) : await api('POST /api/features', { body });
      props.onSaved(saved);
    });
  };

  return (
    <Modal
      title={props.feature ? `Change ${props.feature.name}` : 'Add a feature'}
      description="A part of your website a weekly email can talk about."
      onClose={props.onClose}
      wide
      dismissOnOverlay={false}
      footer={
        <>
          <Button variant="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="feature-form" loading={saving.busy} disabled={!form.name.trim() || !form.url.trim()}>
            {props.feature ? 'Save' : 'Add feature'}
          </Button>
        </>
      }
    >
      <form id="feature-form" class="stack" onSubmit={submit} noValidate>
        <FormError error={saving.error} />
        <div class="form-grid">
          <TextField label="Name" value={form.name} onValue={(v) => set({ name: v })} autoFocus required error={saving.fields.name} />
          <TextField label="Page address" type="url" placeholder="https://www.example.com/fabrics" value={form.url} onValue={(v) => set({ url: v })} required error={saving.fields.url} help="On your own website." />
          <TextArea class="span-2" label="One line about it" optional rows={2} value={form.description ?? ''} onValue={(v) => set({ description: v })} help="Used as the angle for the email." />
          <Select label="How often to pick it" value={String(form.priority ?? 2) as '1' | '2' | '3'} options={PRIORITIES} onValue={(v) => set({ priority: Number(v) as 1 | 2 | 3 })} />
          <div class="field">
            <Switch label="Live" help="Only live features are picked for emails." checked={form.live} onChecked={(v) => set({ live: v })} />
          </div>
        </div>
        {props.segments.length > 0 && (
          <fieldset class="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend class="field-label">Groups it suits</legend>
            <span class="field-help">None ticked means every group.</span>
            {props.segments.map((s) => (
              <Checkbox
                key={s.id}
                label={s.label}
                checked={form.audience.includes(s.id)}
                onChecked={(v) => set({ audience: v ? [...form.audience, s.id] : form.audience.filter((a) => a !== s.id) })}
              />
            ))}
            {saving.fields.audience && <span class="field-error">{saving.fields.audience}</span>}
          </fieldset>
        )}
        <div class="subsection stack">
          <h3 class="section-title">Pictures</h3>
          {form.images.length === 0 && <p class="muted" style={{ margin: 0 }}>A feature needs at least one picture you have the rights to before it can be picked.</p>}
          {form.images.map((img, i) => (
            <div key={img.id ?? i} class="card card-body stack-sm">
              <div class="row-between">
                <div class="row" style={{ gap: 'var(--s3)' }}>
                  {/* A saved picture shows through the app's signed address; a new address once saved. */}
                  {previewOf(props.feature, img.url) && (
                    <span class="thumb">
                      <img src={previewOf(props.feature, img.url)} alt={img.alt} loading="lazy" />
                    </span>
                  )}
                  <strong>Picture {i + 1}</strong>
                </div>
                <IconButton icon="trash" label={`Remove picture ${i + 1}`} size="sm" onClick={() => set({ images: form.images.filter((_, j) => j !== i) })} />
              </div>
              <div class="form-grid">
                <TextField class="span-2" label="Picture address" type="url" value={img.url} onValue={(v) => setImage(i, { url: v })} error={saving.fields[`images.${i}.url`]} />
                <TextField label="What it shows" value={img.alt} onValue={(v) => setImage(i, { alt: v })} help="Read aloud to people who cannot see it." error={saving.fields[`images.${i}.alt`]} />
                <TextField label="Who owns it" value={img.owner} onValue={(v) => setImage(i, { owner: v })} error={saving.fields[`images.${i}.owner`]} />
                <Select label="Rights" value={img.rights} options={RIGHTS} onValue={(v) => setImage(i, { rights: v })} />
                <div class="stack-sm">
                  <Checkbox label="Made by AI" help="AI-made pictures are never used." checked={img.aiMade} onChecked={(v) => setImage(i, { aiMade: v })} />
                  <Checkbox label="Shows a person" checked={img.showsPeople} onChecked={(v) => setImage(i, { showsPeople: v, peopleRelease: v ? img.peopleRelease : false })} />
                  {img.showsPeople && <Checkbox label="We have their written OK" checked={img.peopleRelease} onChecked={(v) => setImage(i, { peopleRelease: v })} />}
                </div>
              </div>
            </div>
          ))}
          <div>
            <Button variant="secondary" icon="plus" onClick={() => set({ images: [...form.images, { url: '', alt: '', owner: props.owner, rights: 'owned', showsPeople: false, peopleRelease: false, aiMade: false }] })}>
              Add a picture
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
