import { useMemo, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import { PermissionBits } from 'librechat-data-provider';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@librechat/client';
import type { FileSelection } from './Preview';
import {
  whatsappAgentShareAtom,
  whatsappAgentShareCompletionAtom,
} from '~/data-provider/Leaf/whatsappAgentShare';
import { useListAgentsQuery } from '~/data-provider/Agents/queries';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import { useLeafContext } from '~/data-provider/Leaf/hooks';
import { createFilexShareMessage } from './shareMessage';
import { useAuthContext, useLocalize } from '~/hooks';

export default function ShareWithAgentDialog({
  files,
  projectName,
  close,
}: {
  files: FileSelection[];
  projectName: string;
  close: () => void;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const context = useLeafContext(user?.id ?? '');
  const agents = useListAgentsQuery({ requiredPermission: PermissionBits.VIEW });
  const openSpecialAgent = useSpecialAgent();
  const setShareQueue = useSetAtom(whatsappAgentShareAtom);
  const setShareCompletion = useSetAtom(whatsappAgentShareCompletionAtom);
  const [selected, setSelected] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const sendingRef = useRef(false);
  const masterAgentId = context.data?.masterAgentId;
  const specialAgents = useMemo(
    () => agents.data?.data.filter((agent) => agent.id !== masterAgentId) ?? [],
    [agents.data?.data, masterAgentId],
  );

  const toggle = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((selectedId) => selectedId !== id) : [...current, id],
    );

  const submit = async () => {
    if (sendingRef.current || !user) return;
    const chosen = [
      ...(masterAgentId && selected.includes(masterAgentId)
        ? [{ id: masterAgentId, name: localize('com_ui_whatsapp_share_attachment_master') }]
        : []),
      ...specialAgents
        .filter((agent) => selected.includes(agent.id))
        .map((agent) => ({ id: agent.id, name: agent.name?.trim() || agent.id })),
    ];
    if (!chosen.length) {
      setError(localize('com_ui_whatsapp_share_attachment_select_agent'));
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError(undefined);
    const returnTo = `${window.location.pathname}${window.location.search}`;
    const message = createFilexShareMessage(files, projectName);
    const shareId = crypto.randomUUID();
    const targets = chosen.map(({ id, name }) => ({ agentId: id, name, message }));
    setShareQueue({
      id: shareId,
      ...(masterAgentId ? { masterAgentId } : {}),
      accountId: user.id,
      chatId: 'filex',
      returnTo,
      targets,
      index: 0,
      phase: 'opening',
    });
    const first = targets[0];
    setShareCompletion({
      accountId: user.id,
      chatId: 'filex',
      returnTo,
      delivered: [],
      pending: targets,
      ...(masterAgentId ? { masterAgentId } : {}),
      opening: true,
    });
    close();

    if (first.agentId === masterAgentId) {
      window.dispatchEvent(new Event('leaf:open-master'));
      return;
    }
    void openSpecialAgent(first.agentId)
      .then((opened) => {
        if (!opened) throw new Error('SPECIAL_AGENT_CONVERSATION_UNAVAILABLE');
      })
      .catch(() => {
        setShareQueue(null);
        setShareCompletion({
          accountId: user.id,
          chatId: 'filex',
          returnTo,
          delivered: [],
          pending: targets,
          ...(masterAgentId ? { masterAgentId } : {}),
          openFailed: true,
        });
      });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && close()}>
      <DialogContent
        showCloseButton={false}
        className="w-[calc(100vw-2rem)] min-w-0 max-w-lg max-h-[85dvh] overflow-x-hidden overflow-y-auto"
      >
        <DialogHeader className="min-w-0">
          <DialogTitle>{localize('com_ui_filex_share_with_ai')}</DialogTitle>
          <DialogDescription className="break-words">
            {localize('com_ui_filex_share_with_ai_description')}
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-3 px-6 pb-4">
          <ul className="text-text-primary min-w-0 max-h-32 overflow-y-auto text-sm">
            {files.map((file) => (
              <li
                key={`${file.projectId}:${file.path}`}
                className="max-w-full truncate"
                title={file.path}
              >
                {file.name}
              </li>
            ))}
          </ul>
          {(context.isLoading || agents.isLoading) && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_share_attachment_loading_agents')}
            </p>
          )}
          {(context.isError || agents.isError) && (
            <p role="alert" className="text-status-error-strong text-sm">
              {localize('com_ui_whatsapp_share_attachment_agents_error')}
            </p>
          )}
          {masterAgentId && (
            <label className="flex cursor-pointer items-center gap-3 rounded-md border p-3">
              <input
                type="checkbox"
                checked={selected.includes(masterAgentId)}
                onChange={() => toggle(masterAgentId)}
              />
              <span>{localize('com_ui_whatsapp_share_attachment_master')}</span>
            </label>
          )}
          {specialAgents.map((agent) => (
            <label
              key={agent.id}
              className="flex cursor-pointer items-center gap-3 rounded-md border p-3"
            >
              <input
                type="checkbox"
                checked={selected.includes(agent.id)}
                onChange={() => toggle(agent.id)}
              />
              <span className="min-w-0 break-words">{agent.name?.trim() || agent.id}</span>
            </label>
          ))}
          {error && (
            <p role="alert" className="text-status-error-strong text-sm">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={sending} onClick={close}>
              {localize('com_ui_cancel')}
            </Button>
            <Button
              disabled={
                sending ||
                selected.length === 0 ||
                context.isLoading ||
                agents.isLoading ||
                context.isError ||
                agents.isError
              }
              onClick={() => void submit()}
            >
              {localize(
                sending
                  ? 'com_ui_whatsapp_share_attachment_submitting'
                  : 'com_ui_filex_share_with_ai_action',
              )}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
