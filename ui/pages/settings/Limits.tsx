/**
 * Settings section: Limits. The safety limits that protect the sending account. Loosening them is
 * allowed but the page says plainly what it risks.
 */
import { useState } from 'preact/hooks';
import type { LimitsInput } from '../../../src/api/contract.js';
import { Banner, Button, Card, Skeleton, TextField, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { useCan } from '../../lib/session.js';
import { useSettingsView } from './context.js';
import { FormError, ServerLocked, useSaving } from './forms.js';

type Form = Record<keyof LimitsInput, string>;

const FIELDS: Array<{ key: keyof LimitsInput; label: string; help: string; suffix?: string }> = [
  { key: 'dailySendCap', label: 'Most emails a day', help: 'Across all weekly emails.' },
  { key: 'warmupDailyCaps', label: 'Warm-up steps', help: 'Daily limits for the first sending days of a new account, separated by commas.' },
  { key: 'minDaysBetweenEmails', label: 'Days between two emails to one person', help: 'At least 7, so nobody gets more than one email a week.' },
  { key: 'repeatGapWeeks', label: 'Weeks before a feature is shown again', help: 'To the same group.' },
  { key: 'waveFirstPercent', label: 'First wave (percent of the group)', help: 'A small first wave shows problems before everyone gets the email.' },
  { key: 'waveGapMinutes', label: 'Minutes between waves', help: 'Time to spot bounces before the next wave.' },
  { key: 'hardBouncePausePercent', label: 'Pause when bounces pass (percent)', help: 'Sending pauses by itself above this.' },
  { key: 'complaintPausePercent', label: 'Pause when spam reports pass (percent)', help: 'Sending pauses by itself above this.' },
  { key: 'runBudgetInr', label: 'Most Claude may spend on one draft (₹)', help: 'The draft stops if it would cost more.' },
];

export default function Section() {
  const { view, setView } = useSettingsView();
  const canEdit = useCan('owner');
  const toast = useToast();
  const saving = useSaving();
  const [form, setForm] = useState<Form | null>(null);
  if (!view) return <Skeleton lines={6} label="Loading limits" />;
  const limits = view.limits;
  const locked = new Set(limits.lockedFields);
  const values: Form =
    form ??
    (Object.fromEntries(FIELDS.map((f) => [f.key, f.key === 'warmupDailyCaps' ? limits.warmupDailyCaps.join(', ') : String(limits[f.key])])) as Form);
  const submit = (e: Event) => {
    e.preventDefault();
    const body: LimitsInput = {
      warmupDailyCaps: values.warmupDailyCaps.split(/[\s,]+/).filter(Boolean).map(Number),
      dailySendCap: Number(values.dailySendCap),
      minDaysBetweenEmails: Number(values.minDaysBetweenEmails),
      repeatGapWeeks: Number(values.repeatGapWeeks),
      hardBouncePausePercent: Number(values.hardBouncePausePercent),
      complaintPausePercent: Number(values.complaintPausePercent),
      waveFirstPercent: Number(values.waveFirstPercent),
      waveGapMinutes: Number(values.waveGapMinutes),
      runBudgetInr: Number(values.runBudgetInr),
    };
    void saving.run(async () => {
      setView(await api('PUT /api/settings/limits', { body }));
      setForm(null);
      toast.good('Limits saved.');
    });
  };
  return (
    <Card title="Limits">
      <form class="stack-lg" onSubmit={submit} noValidate>
        <Banner tone="attention" inline icon="shield">
          These limits protect your email account. Raising them risks your provider blocking it, which can take weeks to fix.
        </Banner>
        <FormError error={saving.error} />
        <div class="form-grid">
          {FIELDS.map((f) => (
            <TextField
              key={f.key}
              label={f.label}
              inputMode={f.key === 'warmupDailyCaps' ? 'text' : 'decimal'}
              value={values[f.key]}
              onValue={(v) => setForm({ ...values, [f.key]: v })}
              readOnly={!canEdit || locked.has(f.key)}
              help={locked.has(f.key) ? <ServerLocked /> : f.help}
              error={saving.fields[f.key]}
            />
          ))}
        </div>
        {canEdit && (
          <div class="form-actions">
            <Button type="submit" variant="primary" loading={saving.busy}>
              Save limits
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}
