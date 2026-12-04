/**
 * Settings section: Team. Who can sign in, their role, who gets the "waiting for your OK" emails,
 * invite links (shown once, with a Copy button) and switching someone off.
 */
import { useState } from 'preact/hooks';
import type { InviteResult, Role, UserView } from '../../../src/api/contract.js';
import { Avatar, Banner, Button, Card, Checkbox, Chip, ConfirmDialog, CopyField, List, ListRow, Modal, Select, Skeleton, Switch, TextField, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { formatRelative } from '../../lib/format.js';
import { useCan, useSession } from '../../lib/session.js';
import { useSettingsView } from './context.js';
import { FormError, useSaving } from './forms.js';

const ROLES: Array<{ value: Role; label: string; help: string }> = [
  { value: 'owner', label: 'Owner', help: 'Can change everything.' },
  { value: 'approver', label: 'Approver', help: 'Approves emails, answers replies, manages contacts and features.' },
  { value: 'viewer', label: 'Viewer', help: 'Can look at everything but not change it.' },
];

function InviteModal(props: { onClose: () => void; onInvited: (result: InviteResult) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('approver');
  const [approvals, setApprovals] = useState(true);
  const saving = useSaving();
  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(async () => props.onInvited(await api('POST /api/team', { body: { name: name.trim(), email: email.trim(), role, receivesApprovals: approvals } })));
  };
  return (
    <Modal title="Invite someone" description="They get a link to set their own password. The link works for 7 days." onClose={props.onClose} dismissOnOverlay={false}>
      <form class="stack" onSubmit={submit} noValidate id="invite-form">
        <FormError error={saving.error} />
        <TextField label="Name" value={name} onValue={setName} error={saving.fields.name} autoFocus />
        <TextField label="Email" type="email" value={email} onValue={setEmail} error={saving.fields.email} />
        <Select label="Role" value={role} options={ROLES.map((r) => ({ value: r.value, label: `${r.label}: ${r.help}` }))} onValue={setRole} />
        {role !== 'viewer' && <Checkbox label="Send them the “waiting for your OK” emails" checked={approvals} onChecked={setApprovals} />}
        <div class="form-actions">
          <Button type="submit" variant="primary" loading={saving.busy}>
            Create invite link
          </Button>
          <Button variant="quiet" onClick={props.onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function InviteLink(props: { result: InviteResult; onClose?: () => void }) {
  return (
    <Banner tone="good" inline icon="link" actions={props.onClose ? <Button size="sm" variant="quiet" onClick={props.onClose}>Done</Button> : undefined}>
      <div class="stack-sm">
        <strong>
          Invite link for {props.result.user.name}
          {props.result.emailed ? ' (also emailed to them)' : ''}
        </strong>
        <span>Send this link to them on WhatsApp or email. It is shown only now.</span>
        <CopyField value={props.result.inviteUrl} label={`Invite link for ${props.result.user.name}`} />
      </div>
    </Banner>
  );
}

function MemberRow(props: { user: UserView; me: boolean; canEdit: boolean; onChanged: () => Promise<void>; onInvite: (r: InviteResult) => void }) {
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const u = props.user;
  const patch = async (body: { role?: Role; receivesApprovals?: boolean; active?: boolean }) => {
    try {
      await api('PATCH /api/team/:id', { params: { id: u.id }, body });
      await props.onChanged();
      toast.good('Saved.');
    } catch (err) {
      toast.problem(err instanceof Error ? err.message : 'That did not work.');
    }
  };
  const status = !u.active ? <Chip>Switched off</Chip> : u.invitePending ? <Chip tone="attention">Invite not accepted yet</Chip> : <Chip tone="info">{ROLES.find((r) => r.value === u.role)?.label}</Chip>;
  return (
    <ListRow
      leading={<Avatar name={u.name} />}
      title={
        <span class="row" style={{ gap: 'var(--s2)' }}>
          {u.name}
          {props.me && <span class="cell-sub">(you)</span>}
        </span>
      }
      subtitle={`${u.email}${u.lastLoginAt ? ` · last signed in ${formatRelative(u.lastLoginAt)}` : ''}`}
      meta={status}
      trailing={
        props.canEdit && !props.me && u.active ? (
          <div class="row member-actions" style={{ gap: 'var(--s2)' }}>
            <select class="select" aria-label={`Role for ${u.name}`} value={u.role} onChange={(e) => void patch({ role: e.currentTarget.value as Role })} style={{ width: 'auto' }}>
              {ROLES.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
            {u.role !== 'viewer' && <Switch hideLabel label={`${u.name} gets the “waiting for your OK” emails`} checked={u.receivesApprovals} onChecked={(c) => void patch({ receivesApprovals: c })} />}
            {u.invitePending && (
              <Button size="sm" variant="quiet" icon="link" onClick={() => void api('POST /api/team/:id/invite', { params: { id: u.id } }).then(props.onInvite)}>
                New link
              </Button>
            )}
            <Button size="sm" variant="quiet" icon="ban" aria-label={`Switch off ${u.name}`} onClick={() => setConfirm(true)} />
            {confirm && (
              <ConfirmDialog
                title={`Switch off ${u.name}?`}
                message="They are signed out everywhere and any Claude connection they allowed stops working. You can switch them on again later."
                confirmLabel="Switch off"
                tone="danger"
                onClose={() => setConfirm(false)}
                onConfirm={async () => {
                  await api('DELETE /api/team/:id', { params: { id: u.id } });
                  await props.onChanged();
                  setConfirm(false);
                }}
              />
            )}
          </div>
        ) : props.canEdit && !u.active ? (
          <Button size="sm" variant="quiet" onClick={() => void patch({ active: true })}>
            Switch on
          </Button>
        ) : undefined
      }
    />
  );
}

export default function Section() {
  const { view, reload } = useSettingsView();
  const { info } = useSession();
  const canEdit = useCan('owner');
  const [inviting, setInviting] = useState(false);
  const [invite, setInvite] = useState<InviteResult | null>(null);
  if (!view) return <Skeleton lines={4} label="Loading the team" />;
  return (
    <Card
      title="Team"
      actions={
        canEdit ? (
          <Button size="sm" variant="primary" icon="plus" onClick={() => setInviting(true)}>
            Invite someone
          </Button>
        ) : undefined
      }
    >
      <div class="stack">
        <p class="section-lead">Approvers can give the OK for weekly emails and answer replies. Viewers can look but not change anything.</p>
        {invite && <InviteLink result={invite} onClose={() => setInvite(null)} />}
        <List label="Team members">
          {view.team.map((u) => (
            <MemberRow key={u.id} user={u} me={u.id === info?.user?.id} canEdit={canEdit} onChanged={reload} onInvite={setInvite} />
          ))}
        </List>
      </div>
      {inviting && (
        <InviteModal
          onClose={() => setInviting(false)}
          onInvited={(result) => {
            setInviting(false);
            setInvite(result);
            void reload();
          }}
        />
      )}
    </Card>
  );
}
