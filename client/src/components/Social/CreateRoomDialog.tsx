import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, DynamicQueryKeys, MutationKeys } from 'librechat-data-provider';
import {
  Button,
  Input,
  Label,
  OGDialog,
  OGDialogContent,
  OGDialogDescription,
  OGDialogFooter,
  OGDialogHeader,
  OGDialogTitle,
  Spinner,
} from '@librechat/client';
import type {
  CreateSocialRoomResponse,
  SocialRoomsResponse,
  SocialRoomSummary,
} from 'librechat-data-provider';
import type { FormEvent } from 'react';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import { useAuthContext, useLocalize } from '~/hooks';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export default function CreateRoomDialog({ open, onOpenChange }: Props) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const lifecycle = useOptionalLeafLifecycle();
  const { user } = useAuthContext();
  const [title, setTitle] = useState('');
  const [attemptGroupId, setAttemptGroupId] = useState<string | null>(null);
  const [creationAttempted, setCreationAttempted] = useState(false);
  const [idempotencyError, setIdempotencyError] = useState(false);
  const idempotencyKey = useRef<string | null>(null);
  const roomsKey = DynamicQueryKeys.socialRooms(user?.id ?? '');
  const context = lifecycle?.context.data;
  const room = context?.room;
  const activeGroupId =
    room?.type === 'single' && room.state === 'READY' && room.groupIds.length === 1
      ? room.groupIds[0]
      : '';
  const activeGroup = context?.groups.find(
    (group) =>
      group.groupId === activeGroupId && ['FRESH', 'CACHED'].includes(group.state),
  );
  const currentAttemptMatchesProject =
    attemptGroupId === null || attemptGroupId === activeGroupId;
  const hasActiveProject = Boolean(
    activeGroup &&
      activeGroupId &&
      currentAttemptMatchesProject &&
      !lifecycle?.context.locked &&
      user?.provider === 'leaf',
  );

  const createRoom = useMutation<
    CreateSocialRoomResponse,
    Error,
    { title: string; groupId: string; idempotencyKey: string; userId: string | undefined }
  >(
    async (input) => {
      if (!input.userId) {
        throw new Error('SOCIAL_IDENTITY_UNAVAILABLE');
      }
      const session = await dataService.getSocialIMSession().catch(() => {
        throw new Error('SOCIAL_SESSION_UNAVAILABLE');
      });
      if (session.principalId !== input.userId) {
        throw new Error('SOCIAL_IDENTITY_UNAVAILABLE');
      }
      return dataService.createSocialRoom({
        idempotencyKey: input.idempotencyKey,
        title: input.title,
        scopeKind: 'leaf_group',
        groupId: input.groupId,
      });
    },
    { mutationKey: [MutationKeys.socialRoomCreate] },
  );

  const reset = () => {
    setTitle('');
    setAttemptGroupId(null);
    setCreationAttempted(false);
    setIdempotencyError(false);
    idempotencyKey.current = null;
    createRoom.reset();
  };

  const closeDialog = (nextOpen: boolean) => {
    if (!nextOpen && createRoom.isLoading) return;
    if (!nextOpen && !creationAttempted) reset();
    onOpenChange(nextOpen);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!hasActiveProject || !activeGroupId || !title.trim() || createRoom.isLoading) return;

    let key = idempotencyKey.current;
    if (key === null) {
      try {
        key = window.crypto.randomUUID();
        idempotencyKey.current = key;
      } catch {
        setIdempotencyError(true);
        return;
      }
    }

    const requestGroupId = attemptGroupId ?? activeGroupId;
    setAttemptGroupId(requestGroupId);
    setCreationAttempted(true);
    try {
      const createdRoom = await createRoom.mutateAsync({
        title: title.trim(),
        groupId: requestGroupId,
        idempotencyKey: key,
        userId: user?.id,
      });
      const currentRooms = queryClient.getQueryData<SocialRoomsResponse>(roomsKey);
      const roomSummary: SocialRoomSummary = { ...createdRoom, groupId: requestGroupId };
      queryClient.setQueryData<SocialRoomsResponse>(roomsKey, {
        ...(currentRooms ?? { rooms: [] }),
        rooms: [
          roomSummary,
          ...(currentRooms?.rooms.filter((entry) => entry.roomId !== roomSummary.roomId) ?? []),
        ],
      });
      void queryClient.invalidateQueries(roomsKey);
      reset();
      onOpenChange(false);
      navigate(`/social/rooms/${encodeURIComponent(createdRoom.roomId)}`);
    } catch {
      // Keep the same key and inputs so retry cannot create a duplicate room.
    }
  };

  let createButtonLabel = localize('com_social_rooms_create_button');
  if (createRoom.isLoading) {
    createButtonLabel = localize('com_social_rooms_creating');
  } else if (creationAttempted && createRoom.isError) {
    createButtonLabel = localize('com_social_rooms_create_retry');
  }

  return (
    <OGDialog open={open} onOpenChange={closeDialog}>
      <OGDialogContent className="max-h-[90dvh] w-11/12 max-w-xl overflow-y-auto">
        <OGDialogHeader>
          <OGDialogTitle>{localize('com_social_rooms_create_title')}</OGDialogTitle>
          <OGDialogDescription>
            {localize('com_social_rooms_dialog_description')}
          </OGDialogDescription>
        </OGDialogHeader>

        <form className="flex flex-col gap-4" onSubmit={submit}>
          <div className="space-y-1.5">
            <Label htmlFor="social-room-title">{localize('com_social_rooms_title_label')}</Label>
            <Input
              id="social-room-title"
              autoComplete="off"
              maxLength={100}
              required
              value={title}
              disabled={creationAttempted}
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          {lifecycle && !context && !lifecycle.context.isError ? (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_social_rooms_projects_loading')}
            </p>
          ) : null}
          {lifecycle?.context.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-3">
              <p className="text-text-secondary text-sm">
                {localize('com_social_rooms_projects_error')}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => void lifecycle.context.refetch()}
              >
                {localize('com_ui_leaf_retry')}
              </Button>
            </div>
          ) : null}
          {context && !hasActiveProject && (
            <p role="status" className="text-text-secondary text-sm">
              {localize('com_social_rooms_no_projects')}
            </p>
          )}
          {createRoom.isError ? (
            <p role="alert" className="text-text-secondary text-sm">
              {localize(
                createRoom.error?.message === 'SOCIAL_SESSION_UNAVAILABLE' ||
                  createRoom.error?.message === 'SOCIAL_IDENTITY_UNAVAILABLE'
                  ? 'com_social_rooms_identity_error'
                  : 'com_social_rooms_create_error',
              )}
            </p>
          ) : null}
          {idempotencyError ? (
            <p role="alert" className="text-text-secondary text-sm">
              {localize('com_social_rooms_create_unavailable')}
            </p>
          ) : null}

          <OGDialogFooter>
            <Button
              type="submit"
              disabled={
                createRoom.isLoading ||
                creationAttempted && !createRoom.isError ||
                !title.trim() ||
                !hasActiveProject
              }
            >
              {createRoom.isLoading ? <Spinner className="size-4" /> : null}
              {createButtonLabel}
            </Button>
          </OGDialogFooter>
        </form>
      </OGDialogContent>
    </OGDialog>
  );
}
