/**
 * Add a contact, or record consent for one. Consent needs how, when and where the proof is kept;
 * without it the person is kept only and never emailed.
 */
import { useState } from 'preact/hooks';
import type { ConsentInputBody, ConsentMethodView, ContactDetail, SegmentView } from '../../../src/api/contract.js';
import { Button, Checkbox, Modal, Select, TextField } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { FormError, useSaving } from '../settings/forms.js';

const METHODS: Array<{ value: ConsentMethodView; label: string }> = [
  { value: 'form', label: 'Signed up on a form' },
  { value: 'written_reply', label: 'Said yes in writing' },
  { value: 'other', label: 'Another way, with written proof' },
];

/** Today on the person's own calendar (the UTC date is yesterday before 05:30 in India). */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today means now; another day means that day at noon, safely inside it in any time zone. */
function agreedAt(date: string): string {
  return date === today() ? new Date().toISOString() : new Date(`${date}T12:00:00`).toISOString();
}

/** The consent fields, shared by "Add a contact" and "Record consent". */
export function useConsentFields() {
  const [method, setMethod] = useState<ConsentMethodView>('form');
  const [date, setDate] = useState(today());
  const [proof, setProof] = useState('');
  const [where, setWhere] = useState('');
  const body = (): ConsentInputBody => ({ method, at: agreedAt(date), proof: proof.trim(), ...(where.trim() ? { where: where.trim() } : {}) });
  const render = (fields: Record<string, string>) => (
    <div class="form-grid">
      <Select label="How they agreed" value={method} options={METHODS} onValue={setMethod} />
      <TextField label="Date they agreed" type="date" value={date} onValue={setDate} error={fields['consent.at']} />
      <TextField class="span-2" label="Where the proof is kept" placeholder="For example: signup form export, 1 Dec 2026" value={proof} onValue={setProof} error={fields['consent.proof']} help="Needed by law if anyone asks." />
      <TextField class="span-2" label="Where they agreed" optional placeholder="For example: newsletter form on our website" value={where} onValue={setWhere} />
    </div>
  );
  return { body, render, ready: Boolean(date && proof.trim()) };
}

export function AddContactModal(props: { segments: SegmentView[]; onClose: () => void; onAdded: (detail: ContactDetail) => void }) {
  const saving = useSaving();
  const consent = useConsentFields();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [company, setCompany] = useState('');
  const [segment, setSegment] = useState(props.segments[0]?.id ?? '');
  const [agreed, setAgreed] = useState(true);

  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(async () => {
      const detail = await api('POST /api/contacts', {
        body: { email: email.trim(), segment, ...(name.trim() ? { name: name.trim() } : {}), ...(company.trim() ? { company: company.trim() } : {}), consent: agreed ? consent.body() : null },
      });
      props.onAdded(detail);
    });
  };

  return (
    <Modal
      title="Add a contact"
      description="One person at a time. For many people, import a spreadsheet instead."
      onClose={props.onClose}
      dismissOnOverlay={false}
      footer={
        <>
          <Button variant="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="add-contact" loading={saving.busy} disabled={!email.trim() || (agreed && !consent.ready)}>
            Add contact
          </Button>
        </>
      }
    >
      <form id="add-contact" class="stack" onSubmit={submit} noValidate>
        <FormError error={saving.error} />
        <div class="form-grid">
          <TextField class="span-2" label="Email address" type="email" value={email} onValue={setEmail} autoFocus required error={saving.fields.email} />
          <TextField label="Name" optional value={name} onValue={setName} error={saving.fields.name} />
          <TextField label="Company" optional value={company} onValue={setCompany} />
          <Select class="span-2" label="Group" value={segment} options={props.segments.map((s) => ({ value: s.id, label: s.label }))} onValue={setSegment} error={saving.fields.segment} />
        </div>
        <Checkbox label="They agreed to get our emails" help="Without this they are kept only and never emailed." checked={agreed} onChecked={setAgreed} />
        {agreed && consent.render(saving.fields)}
      </form>
    </Modal>
  );
}
