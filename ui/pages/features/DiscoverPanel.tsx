/**
 * "Find features on my website": reads the home page, its menu and sitemap, and proposes features.
 * Nothing is saved until the person ticks proposals and confirms the rights to any picture used,
 * so an image never reaches an email without someone saying it may.
 */
import { useState } from 'preact/hooks';
import type { AcceptProposalsRequest, DiscoverResult, FeatureProposal, FeatureView } from '../../../src/api/contract.js';
import { Banner, Button, Checkbox, Icon, TextArea, TextField } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { count } from '../../lib/format.js';
import { FormError, useSaving } from '../settings/forms.js';
import '../settings/settings.css';

interface ImageChoice {
  use: boolean;
  showsPeople: boolean;
  peopleRelease: boolean;
}

interface Draft {
  pick: boolean;
  name: string;
  description: string;
  images: Record<string, ImageChoice>;
}

function draftFor(p: FeatureProposal): Draft {
  return { pick: !p.alreadyAdded, name: p.name, description: p.description, images: {} };
}

export function DiscoverPanel(props: { onSaved: (features: FeatureView[]) => void; owner: string; saveLabel?: string }) {
  const [result, setResult] = useState<DiscoverResult | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const finding = useSaving();
  const saving = useSaving();

  const find = () =>
    void finding.run(async () => {
      const answer = await api('POST /api/features/discover');
      setResult(answer);
      setDrafts(Object.fromEntries(answer.proposals.map((p) => [p.key, draftFor(p)])));
    });

  const update = (key: string, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [key]: { ...(d[key] as Draft), ...patch } }));
  const updateImage = (key: string, url: string, patch: Partial<ImageChoice>) =>
    setDrafts((d) => {
      const draft = d[key] as Draft;
      const current = draft.images[url] ?? { use: false, showsPeople: false, peopleRelease: false };
      return { ...d, [key]: { ...draft, images: { ...draft.images, [url]: { ...current, ...patch } } } };
    });

  const picked = (result?.proposals ?? []).filter((p) => drafts[p.key]?.pick && !p.alreadyAdded);

  const save = () =>
    void saving.run(async () => {
      const items: AcceptProposalsRequest['items'] = picked.map((p) => {
        const draft = drafts[p.key] as Draft;
        return {
          key: p.key,
          name: draft.name.trim() || p.name,
          url: p.url,
          description: draft.description.trim(),
          audience: [],
          live: true,
          images: p.images
            .filter((img) => draft.images[img.url]?.use)
            .map((img) => {
              const choice = draft.images[img.url] as ImageChoice;
              return { url: img.url, alt: img.alt || draft.name, owner: props.owner, rights: 'owned' as const, showsPeople: choice.showsPeople, peopleRelease: choice.showsPeople && choice.peopleRelease };
            }),
        };
      });
      props.onSaved(await api('POST /api/features/discover/accept', { body: { items } }));
    });

  if (!result) {
    return (
      <div class="stack">
        <p class="section-lead">We read your home page, the links in its menu and your sitemap, then suggest features to write about. Nothing is saved until you choose.</p>
        <FormError error={finding.error} />
        <div class="form-actions">
          <Button variant="primary" icon="search" loading={finding.busy} onClick={find}>
            {finding.busy ? 'Reading your website…' : 'Find features on my website'}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div class="stack-lg">
      <p class="section-lead" role="status">
        Read {count(result.pagesRead, 'page')}. {result.proposals.length === 0 ? 'No features found.' : `Found ${count(result.proposals.length, 'possible feature')}.`}{' '}
        {result.usedClaude ? 'Claude wrote the descriptions.' : 'Descriptions come from the pages themselves.'}
      </p>
      {result.notes.length > 0 && (
        <Banner tone="info" inline>
          <div class="stack-sm">
            {result.notes.map((n) => (
              <span key={n}>{n}</span>
            ))}
          </div>
        </Banner>
      )}
      {result.proposals.length === 0 && (
        <Banner tone="attention" inline actions={<Button size="sm" onClick={find} loading={finding.busy}>Try again</Button>}>
          Check that your website address in Settings, Company is right, or add features by hand.
        </Banner>
      )}
      <div class="stack">
        {result.proposals.map((p) => {
          const draft = drafts[p.key] ?? draftFor(p);
          return (
            <div key={p.key} class="card card-body proposal">
              <input type="checkbox" checked={draft.pick && !p.alreadyAdded} disabled={p.alreadyAdded} aria-label={`Add ${draft.name}`} onChange={(e) => update(p.key, { pick: e.currentTarget.checked })} />
              <div class="stack-sm">
                {p.alreadyAdded ? (
                  <div class="row">
                    <strong>{p.name}</strong>
                    <span class="chip">Already added</span>
                  </div>
                ) : (
                  <TextField label="Name" value={draft.name} onValue={(v) => update(p.key, { name: v })} disabled={!draft.pick} />
                )}
                <a class="cell-sub truncate" href={p.url} target="_blank" rel="noopener noreferrer">
                  {p.url} <Icon name="external" size="sm" />
                </a>
                {!p.alreadyAdded && draft.pick && (
                  <>
                    <TextArea label="One line about it" rows={2} value={draft.description} onValue={(v) => update(p.key, { description: v })} help="Used as the angle for the email." />
                    {p.images.length > 0 ? (
                      <div class="rights">
                        <span class="muted">Pictures on this page. Tick only the ones you own or have a licence for.</span>
                        {p.images.slice(0, 4).map((img) => {
                          const choice = draft.images[img.url] ?? { use: false, showsPeople: false, peopleRelease: false };
                          return (
                            <div class="rights-row" key={img.url}>
                              <div class="thumb">
                                <img src={img.preview} alt={img.alt} loading="lazy" />
                              </div>
                              <div class="stack-sm">
                                <Checkbox label="Use this picture: we own it or have a licence" checked={choice.use} onChecked={(v) => updateImage(p.key, img.url, { use: v })} />
                                {choice.use && <Checkbox label="It shows a person" checked={choice.showsPeople} onChecked={(v) => updateImage(p.key, img.url, { showsPeople: v })} />}
                                {choice.use && choice.showsPeople && (
                                  <Checkbox label="We have their written OK to use it" help="Without it the picture is never used in an email." checked={choice.peopleRelease} onChecked={(v) => updateImage(p.key, img.url, { peopleRelease: v })} />
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <span class="muted">No pictures found on this page. You can add one later.</span>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <FormError error={saving.error} />
      <div class="form-actions">
        <Button variant="primary" loading={saving.busy} disabled={picked.length === 0} onClick={save}>
          {props.saveLabel ?? `Add ${count(picked.length, 'feature')}`}
        </Button>
        <Button variant="quiet" onClick={find} loading={finding.busy}>
          Look again
        </Button>
      </div>
    </div>
  );
}
