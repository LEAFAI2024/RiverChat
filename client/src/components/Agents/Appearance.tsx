import React, { useState } from 'react';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { OGDialog, OGDialogContent, OGDialogTitle, OGDialogTrigger } from '@librechat/client';
import type { Agent } from 'librechat-data-provider';
import type {
  AssistantFaceAccessory,
  AssistantFaceMood,
} from '~/components/UnifiedSidebar/AssistantFaceIcon';
import AssistantFaceIcon from '~/components/UnifiedSidebar/AssistantFaceIcon';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { renderAgentAvatar } from '~/utils/agents';
import { useLocalize } from '~/hooks';

const options = [
  'original',
  'neutral',
  'happy',
  'playful',
  'focused',
  'angry',
  'sad',
  'sleepy',
  'crying',
  'tongue',
  'toothy',
  'bow',
  'flower',
  'glasses',
  'sunglasses',
  'cigarette',
  'hardhat',
  'headphones',
  'hat',
  'earring',
] as const;
type Appearance = (typeof options)[number];
const moods: readonly AssistantFaceMood[] = [
  'neutral',
  'happy',
  'playful',
  'focused',
  'angry',
  'sad',
  'sleepy',
  'crying',
  'tongue',
  'toothy',
];
const accessories: readonly AssistantFaceAccessory[] = [
  'bow',
  'flower',
  'glasses',
  'sunglasses',
  'cigarette',
  'hardhat',
  'headphones',
  'hat',
  'earring',
];
const defaults: Record<string, Appearance> = {
  'LEAF Assistant': 'neutral',
  'Staff Agent': 'happy',
  'Operating Agent': 'playful',
};

function Face({ appearance, className }: { appearance: Appearance; className: string }) {
  const mood: AssistantFaceMood = moods.includes(appearance as AssistantFaceMood)
    ? (appearance as AssistantFaceMood)
    : 'happy';
  const accessory: AssistantFaceAccessory = accessories.includes(
    appearance as AssistantFaceAccessory,
  )
    ? (appearance as AssistantFaceAccessory)
    : 'none';
  return <AssistantFaceIcon animated mood={mood} accessory={accessory} className={className} />;
}

export default function AgentAppearance({
  agent,
  size = 'sm',
  editable = false,
}: {
  agent: Agent;
  size?: 'icon' | 'sidebar' | 'sm' | 'md';
  editable?: boolean;
}) {
  const { user } = useAuthContext();
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const leafLifecycle = useOptionalLeafLifecycle();
  const appearanceId =
    agent.name === 'LEAF Assistant'
      ? (leafLifecycle?.context.data?.masterAgentId ?? agent.id)
      : agent.id;
  const [open, setOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const key = [QueryKeys.agentAppearance, user?.id];
  const query = useQuery(key, dataService.getAgentAppearance, {
    enabled: !!user?.id,
    retry: false,
  });
  const mutation = useMutation(
    (appearance: Appearance) => dataService.setAgentAppearance(appearanceId, appearance),
    {
      onMutate: async () => {
        await queryClient.cancelQueries(key);
      },
      onSuccess: async (result) => {
        await queryClient.cancelQueries(key);
        queryClient.setQueryData<Record<string, string>>(key, (old) => ({
          ...old,
          [appearanceId]: result.appearance,
        }));
        setOpen(false);
      },
    },
  );
  const saved = query.data?.[appearanceId] ?? query.data?.[agent.id];
  const reset = useMutation(dataService.clearAgentAppearance, {
    onMutate: async () => {
      await queryClient.cancelQueries(key);
    },
    onSuccess: async () => {
      await queryClient.cancelQueries(key);
      queryClient.setQueryData(key, {});
      setConfirmReset(false);
    },
  });
  const appearance = options.find((option) => option === saved) ?? defaults[agent.name ?? ''];
  const sizes = {
    icon: 'size-5',
    sidebar: 'size-7 md:size-9',
    sm: 'size-12 sm:size-14',
    md: 'size-16 sm:size-20 md:size-24',
  };
  const sizeClass = sizes[size];
  const avatar =
    appearance && appearance !== 'original' ? (
      <Face appearance={appearance} className={sizeClass} />
    ) : (
      renderAgentAvatar(agent, { size, showBorder: false })
    );
  if (!editable || !user?.id) return avatar;
  return (
    <OGDialog open={open} onOpenChange={setOpen}>
      <OGDialogTrigger asChild>
        <button
          type="button"
          aria-label={localize('com_ui_agent_appearance_choose')}
          onClick={(event) => {
            event.stopPropagation();
          }}
          className="focus-visible:ring-border-heavy pointer-events-auto rounded-lg focus-visible:ring-2"
        >
          {avatar}
        </button>
      </OGDialogTrigger>
      <OGDialogContent className="w-11/12 max-w-xl">
        <OGDialogTitle>{localize('com_ui_agent_appearance_choose')}</OGDialogTitle>
        {query.isError ? (
          <div role="alert">
            <p>{localize('com_ui_agent_appearance_load_error')}</p>
            <button type="button" onClick={() => void query.refetch()}>
              {localize('com_ui_retry')}
            </button>
          </div>
        ) : (
          <div className="grid max-h-[65vh] grid-cols-4 gap-3 overflow-y-auto p-2">
            {options.map((option) => (
              <button
                key={option}
                type="button"
                disabled={mutation.isLoading || reset.isLoading || query.isLoading}
                aria-label={localize(`com_ui_agent_appearance_${option}`)}
                aria-pressed={appearance === option}
                onClick={() => mutation.mutate(option)}
                className="hover:bg-surface-hover focus-visible:ring-border-heavy rounded-lg p-2 focus-visible:ring-2 aria-pressed:ring-2"
              >
                {option === 'original' ? (
                  renderAgentAvatar(agent, { size: 'sm', showBorder: false })
                ) : (
                  <Face appearance={option} className="mx-auto size-12" />
                )}
                <span className="text-text-secondary mt-1 block text-xs">
                  {localize(`com_ui_agent_appearance_${option}`)}
                </span>
              </button>
            ))}
          </div>
        )}
        {mutation.isError && <p role="alert">{localize('com_ui_agent_appearance_save_error')}</p>}
        {reset.isError && <p role="alert">{localize('com_ui_agent_appearance_save_error')}</p>}
        {confirmReset ? (
          <div className="flex items-center gap-3">
            <span>{localize('com_ui_agent_appearance_reset_confirm')}</span>
            <button
              type="button"
              disabled={reset.isLoading || mutation.isLoading}
              onClick={() => reset.mutate()}
            >
              {localize('com_ui_confirm')}
            </button>
            <button type="button" onClick={() => setConfirmReset(false)}>
              {localize('com_ui_cancel')}
            </button>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmReset(true)}>
            {localize('com_ui_agent_appearance_reset_all')}
          </button>
        )}
      </OGDialogContent>
    </OGDialog>
  );
}
