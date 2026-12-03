import { useState } from 'react';
import { useLeafLifecycle, useOptionalLeafLifecycle, useSelectLeafRoom } from '~/data-provider/Leaf';
import { useAvailableRiverChatProjects } from '~/data-provider/Leaf/availableProjects';
import useLocalize from '~/hooks/useLocalize';

export default function OnboardingProjects({ onComplete, busy }: { onComplete(): void; busy: boolean }) {
  const lifecycle = useOptionalLeafLifecycle();
  if (!lifecycle) return <ProjectUnavailable onComplete={onComplete} busy={busy} />;
  return <AvailableProjects accountId={lifecycle.accountId} onComplete={onComplete} busy={busy} />;
}

function ProjectUnavailable({ onComplete, busy }: { onComplete(): void; busy: boolean }) {
  const localize = useLocalize();
  return <><p>{localize('com_onboarding_projects_unavailable')}</p><button disabled={busy} onClick={onComplete}>{localize('com_onboarding_skip_projects')}</button></>;
}

function AvailableProjects({ accountId, onComplete, busy }: { accountId: string; onComplete(): void; busy: boolean }) {
  const localize = useLocalize();
  const { context } = useLeafLifecycle(accountId);
  const projects = useAvailableRiverChatProjects(accountId, !!context.data && !context.locked);
  const selectRoom = useSelectLeafRoom(accountId);
  const [selected, setSelected] = useState('');
  const [failed, setFailed] = useState(false);
  const select = async () => {
    setFailed(false);
    try {
      const room = await selectRoom.mutateAsync({ type: 'single', groupIds: [selected] });
      if (room.state !== 'READY' || room.type !== 'single' || room.groupIds.length !== 1 || room.groupIds[0] !== selected) throw new Error('PROJECT_NOT_READY');
      onComplete();
    } catch { setFailed(true); }
  };
  return <>
    <h1>{localize('com_onboarding_projects_title')}</h1>
    <p>{localize('com_onboarding_projects_note')}</p>
    {projects.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
    {projects.isError && <p role="alert">{localize('com_onboarding_projects_unavailable')}</p>}
    {(projects.data ?? []).map((project) => <label key={project.groupId}><input type="radio" name="onboarding-project" value={project.groupId} checked={selected === project.groupId} onChange={() => setSelected(project.groupId)} /> {project.name || project.groupId}</label>)}
    {failed && <p role="alert">{localize('com_onboarding_error')}</p>}
    <button disabled={!selected || busy || selectRoom.isLoading} onClick={() => void select()}>{localize('com_onboarding_select_project')}</button>
    <button disabled={busy || selectRoom.isLoading} onClick={onComplete}>{localize('com_onboarding_skip_projects')}</button>
  </>;
}
