/** Settings section: Schedule. When the draft is written, when it may go out, and the weekly report. */
import { Card, Skeleton, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { useSettingsView } from './context.js';
import { ScheduleForm } from './forms.js';

export default function Section() {
  const { view, setView } = useSettingsView();
  const toast = useToast();
  if (!view) return <Skeleton lines={5} label="Loading the schedule" />;
  return (
    <Card title="Schedule">
      <ScheduleForm
        initial={view.schedule}
        submitLabel="Save schedule"
        onSave={async (body) => {
          setView(await api('PUT /api/settings/schedule', { body }));
          toast.good('Schedule saved. It takes effect straight away.');
        }}
      />
    </Card>
  );
}
