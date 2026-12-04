/**
 * The contacts import wizard: upload a spreadsheet, match its columns, say how consent was given,
 * check a dry run, then import. Used on its own page and inside the setup wizard. A row becomes
 * "Can be emailed" only with a date they agreed; everyone else is kept only.
 */
import { useState } from 'preact/hooks';
import type { ConsentMethodView, ContactField, ImportPreview, ImportResult } from '../../../src/api/contract.js';
import { Banner, Button, Icon, Select, Stepper, TextField } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { formatNumber } from '../../lib/format.js';
import { useApi } from '../../lib/hooks.js';
import { FormError, useSaving } from '../settings/forms.js';
import '../settings/settings.css';

const MAX_BYTES = 5 * 1024 * 1024;

export const FIELD_LABELS: Record<ContactField, string> = {
  email: 'Email address',
  name: 'Name',
  company: 'Company',
  role: 'Role or job title',
  segment: 'Group',
  country: 'Country',
  source: 'Where they came from',
  last_activity_at: 'Last active (date)',
  consent_method: 'How they agreed',
  consent_at: 'Date they agreed',
  consent_where: 'Where they agreed',
  consent_proof: 'Proof of agreement',
  notice_version: 'Privacy notice version',
  consent_wording: 'Words they agreed to',
  topics: 'Topics',
  consent_ip: 'IP address at sign-up',
  consent_user_agent: 'Browser at sign-up',
};

const METHODS: Array<{ value: ConsentMethodView; label: string }> = [
  { value: 'form', label: 'They signed up on a form (website, event, shop)' },
  { value: 'written_reply', label: 'They said yes in writing (email or message)' },
  { value: 'other', label: 'Another way, with written proof' },
];

type Stage = 'upload' | 'match' | 'consent' | 'check' | 'done';
const STAGES: Array<{ id: Stage; label: string }> = [
  { id: 'upload', label: 'Upload' },
  { id: 'match', label: 'Match columns' },
  { id: 'consent', label: 'Consent' },
  { id: 'check', label: 'Check' },
  { id: 'done', label: 'Done' },
];

export function ImportWizard(props: { onDone?: (result: ImportResult) => void; doneLabel?: string }) {
  const settings = useApi('GET /api/settings');
  const segments = settings.data?.company.segments ?? [];
  const [stage, setStage] = useState<Stage>('upload');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [mapping, setMapping] = useState<Record<string, ContactField | null>>({});
  const [group, setGroup] = useState('');
  const [method, setMethod] = useState<ConsentMethodView>('form');
  const [proof, setProof] = useState('');
  const [where, setWhere] = useState('');
  const [dry, setDry] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [over, setOver] = useState(false);
  const saving = useSaving();
  const defaultGroup = group || segments[0]?.id || '';
  const dateColumn = Object.entries(mapping).find(([, f]) => f === 'consent_at')?.[0] ?? '';
  const proofMapped = Object.values(mapping).includes('consent_proof');

  const read = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BYTES) return saving.setError('That file is larger than 5 MB. Please split it into smaller files.');
    void saving.run(async () => {
      const text = await file.text();
      const answer = await api('POST /api/contacts/import/preview', { body: { csv: text } });
      setCsv(text);
      setFileName(file.name);
      setPreview(answer);
      setMapping(answer.suggestedMapping);
      setStage('match');
    });
  };

  const body = (dryRun: boolean) => ({
    csv,
    mapping,
    defaultSegment: defaultGroup,
    consentDefaults: dateColumn && (proof.trim() || proofMapped) ? { method, proof: proof.trim(), ...(where.trim() ? { where: where.trim() } : {}) } : null,
    dryRun,
  });

  const check = () =>
    void saving.run(async () => {
      setDry(await api('POST /api/contacts/import', { body: body(true) }));
      setStage('check');
    });

  const importNow = () =>
    void saving.run(async () => {
      const answer = await api('POST /api/contacts/import', { body: body(false) });
      setResult(answer);
      setStage('done');
    });

  const setDateColumn = (column: string) =>
    setMapping((m) => Object.fromEntries(Object.entries(m).map(([c, f]) => [c, c === column ? 'consent_at' : f === 'consent_at' ? null : f])));

  const fieldOptions = [{ value: '', label: 'Do not use' }, ...Object.entries(FIELD_LABELS).map(([value, label]) => ({ value, label }))];
  const stageIndex = STAGES.findIndex((s) => s.id === stage);

  return (
    <div class="stack-lg">
      <Stepper steps={STAGES} current={stageIndex} finished={stage === 'done'} orientation="horizontal" label="Import steps" />
      <FormError error={saving.error} />

      {stage === 'upload' && (
        <div class="stack">
          <label
            class={`drop-zone ${over ? 'over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              read(e.dataTransfer?.files[0]);
            }}
          >
            <Icon name="upload" size="lg" />
            <strong>Drop your spreadsheet here, or choose a file</strong>
            <span>A CSV file, up to 5 MB. In Excel or Google Sheets use “Download as CSV”.</span>
            <input type="file" accept=".csv,text/csv" class="visually-hidden" onChange={(e) => read(e.currentTarget.files?.[0])} />
            <span class="btn btn-secondary" aria-hidden="true">
              {saving.busy ? 'Reading…' : 'Choose a file'}
            </span>
          </label>
          <p class="muted">The first row should have column names. You will match them to our fields in the next step.</p>
        </div>
      )}

      {stage === 'match' && preview && (
        <div class="stack">
          <p class="section-lead">
            <strong>{fileName}</strong>: {formatNumber(preview.rowCount)} rows. Tell us what each column holds.
          </p>
          <div>
            {preview.columns.map((column, i) => (
              <div class="map-row" key={column}>
                <div class="cell-main">
                  <strong>{column || `Column ${i + 1}`}</strong>
                  <span class="sample">{preview.sampleRows.map((r) => r[i] ?? '').filter(Boolean).slice(0, 2).join(', ') || 'empty'}</span>
                </div>
                <Icon name="arrow-right" size="sm" />
                <select class="select" aria-label={`What ${column} holds`} value={mapping[column] ?? ''} onChange={(e) => setMapping({ ...mapping, [column]: (e.currentTarget.value || null) as ContactField | null })}>
                  {fieldOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
          {!Object.values(mapping).includes('email') && (
            <Banner tone="attention" inline>
              Choose which column has the email address.
            </Banner>
          )}
          <div class="preview-table" tabIndex={0} aria-label="The first rows of your file">
            <table>
              <thead>
                <tr>
                  {preview.columns.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.sampleRows.map((row, r) => (
                  <tr key={r}>
                    {preview.columns.map((c, i) => (
                      <td key={c}>{row[i] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div class="form-actions">
            <Button variant="primary" disabled={!Object.values(mapping).includes('email')} onClick={() => setStage('consent')}>
              Continue
            </Button>
            <Button variant="quiet" onClick={() => setStage('upload')}>
              Choose another file
            </Button>
          </div>
        </div>
      )}

      {stage === 'consent' && preview && (
        <div class="stack">
          <Banner tone="info" inline icon="shield">
            Only people who agreed to get your emails are ever emailed. Everyone else is kept in your list but never emailed.
          </Banner>
          <Select
            label="Which column has the date they agreed?"
            value={dateColumn}
            options={[{ value: '', label: 'No such column: keep everyone as “Kept only”' }, ...preview.columns.map((c) => ({ value: c, label: c }))]}
            onValue={setDateColumn}
            help="Rows without a date stay “Kept only”."
          />
          {dateColumn && (
            <div class="form-grid">
              {!Object.values(mapping).includes('consent_method') && <Select class="span-2" label="How did they agree?" value={method} options={METHODS} onValue={setMethod} />}
              {!Object.values(mapping).includes('consent_proof') && (
                <TextField class="span-2" label="Where is the proof kept?" placeholder="For example: signup form export, Google Drive, Nov 2026" value={proof} onValue={setProof} help="Needed by law if anyone asks." error={saving.fields['consentDefaults.proof']} />
              )}
              <TextField class="span-2" label="Where did they agree?" optional placeholder="For example: newsletter form on our website" value={where} onValue={setWhere} />
            </div>
          )}
          {!Object.values(mapping).includes('segment') || segments.length > 0 ? (
            <Select label="Group for rows that have none" value={defaultGroup} options={segments.map((s) => ({ value: s.id, label: s.label }))} onValue={setGroup} />
          ) : null}
          <div class="form-actions">
            <Button variant="primary" loading={saving.busy} disabled={Boolean(dateColumn) && !proof.trim() && !Object.values(mapping).includes('consent_proof')} onClick={check}>
              Check the file
            </Button>
            <Button variant="quiet" onClick={() => setStage('match')}>
              Back
            </Button>
          </div>
        </div>
      )}

      {stage === 'check' && dry && (
        <div class="stack">
          <p class="section-lead">Nothing is saved yet. This is what the import will do:</p>
          <ImportSummary result={dry} />
          <div class="form-actions">
            <Button variant="primary" loading={saving.busy} disabled={dry.created + dry.updated === 0} onClick={importNow}>
              Import {formatNumber(dry.created + dry.updated)} contacts
            </Button>
            <Button variant="quiet" onClick={() => setStage('consent')}>
              Back
            </Button>
          </div>
        </div>
      )}

      {stage === 'done' && result && (
        <div class="stack">
          <Banner tone="good" inline icon="check-circle">
            <strong>
              {formatNumber(result.created + result.updated)} contacts imported. {formatNumber(result.canEmail)} can be emailed.
            </strong>
          </Banner>
          <ImportSummary result={result} />
          <div class="form-actions">
            <Button variant="primary" onClick={() => props.onDone?.(result)} href={props.onDone ? undefined : '/contacts'}>
              {props.doneLabel ?? 'See your contacts'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ImportSummary({ result }: { result: ImportResult }) {
  const rows: Array<{ n: number; text: string; tone?: 'problem' }> = [
    { n: result.canEmail, text: 'can be emailed (they agreed, with a date)' },
    { n: result.keptOnly, text: 'kept only: saved but never emailed' },
    { n: result.doNotEmail, text: 'skipped: on your Do not email list' },
    { n: result.invalid.length, text: result.invalid.length === 1 ? 'problem row' : 'problem rows', tone: 'problem' },
  ];
  return (
    <div class="stack-sm">
      <ul class="summary-list">
        {rows.map((r) => (
          <li key={r.text}>
            <span class="num">{formatNumber(r.n)}</span>
            <span>{r.text}</span>
          </li>
        ))}
      </ul>
      {result.keptWithdrawn > 0 && <p class="muted">{formatNumber(result.keptWithdrawn)} of them had withdrawn earlier, so they stay kept only.</p>}
      {result.invalid.length > 0 && (
        <Banner tone="attention" inline>
          <div class="stack-sm">
            {result.invalid.slice(0, 8).map((p) => (
              <span key={p.line}>
                Line {p.line}: {p.problem}
              </span>
            ))}
            {result.invalid.length > 8 && <span>…and {result.invalid.length - 8} more.</span>}
          </div>
        </Banner>
      )}
    </div>
  );
}
