import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import debounce from 'lodash/debounce';
import { Constants } from 'librechat-data-provider';
import { SetterOrUpdater, useRecoilValue } from 'recoil';
import type { TFile } from 'librechat-data-provider';
import type { PendingTextAttachmentDraft } from '~/utils';
import type { ExtendedFile } from '~/common';
import {
  applyPendingPastesToDraft,
  clearDraft,
  getDraft,
  getFilesDraft,
  getNewConversationDraftId,
  getPendingDraftId,
  isAskAnswerDraftId,
  isNewConversationDraftId,
  migrateFilesDraft,
  migrateTextDraft,
  setDraft,
  setFilesDraft,
} from '~/utils';
import { hasInFlightUpload } from '~/hooks/Files/useFileHandling';
import { useChatFormContext } from '~/Providers';
import { useGetFiles } from '~/data-provider';
import store from '~/store';
import type { ComposerLease } from '~/data-provider/Leaf/composer';
import { useNativeComposerScope } from '~/data-provider/Leaf/composer-provider';
import { nativeComposer } from '~/data-provider/Leaf/native-composer';
import { composerTargetKey } from '../../../../packages/data-provider/src/leaf-composer';
import { isLeafSessionCurrent } from '~/data-provider/Leaf/session';

export const useAutoSave = ({
  index = 0,
  isSubmitting,
  conversationId: _conversationId,
  draftId,
  textAreaRef,
  setFiles,
  files,
}: {
  index?: number;
  isSubmitting?: boolean;
  conversationId?: string | null;
  /** Explicit draft-key override: wins over the conversation id AND the
   *  PENDING_CONVO redirect. Set while an `ask_user_question` pause turns the
   *  composer into the answer box: the answer phase drafts under its own key,
   *  and the key change itself drives the save/restore swap below, so the
   *  conversation draft is stashed on entry and restored when the question
   *  resolves. */
  draftId?: string | null;
  textAreaRef?: React.RefObject<HTMLTextAreaElement>;
  files: Map<string, ExtendedFile>;
  setFiles: SetterOrUpdater<Map<string, ExtendedFile>>;
}) => {
  // setting for auto-save
  const { setValue } = useChatFormContext();
  const saveDrafts = useRecoilValue<boolean>(store.saveDrafts);
  const pendingDraftId = getPendingDraftId(index);
  const conversationDraftId =
    _conversationId === Constants.NEW_CONVO ? getNewConversationDraftId(index) : _conversationId;
  const conversationId = draftId ?? (isSubmitting ? pendingDraftId : conversationDraftId);
  const composerLease = useNativeComposerScope(conversationId, _conversationId);
  const previousComposerLease = useRef<ComposerLease | undefined>();
  const restoredScope = useRef<string | null>(null);
  const scopeKey = composerLease ? composerTargetKey(composerLease.target) : null;
  const activeScope = useRef(scopeKey);
  activeScope.current = scopeKey;

  const [currentConversationId, setCurrentConversationId] = useState<string | null>(null);
  const fileIds = useMemo(() => Array.from(files.keys()), [files]);
  const { data: fileList } = useGetFiles<TFile[]>();
  const filesRef = useRef(files);
  filesRef.current = files;

  const restoreFiles = useCallback(
    (id: string, lease?: ComposerLease): PendingTextAttachmentDraft[] => {
      const filesDraft = getFilesDraft(id, lease);

      /** Restoring adds what the draft holds; it never clears. The conversation
       * swap below owns that, and does it explicitly before calling here — while
       * the file-cache path runs on every `QueryKeys.files` write (an upload
       * landing, an SSE attachment during a run), where an empty draft means the
       * write has not caught up yet, not that the user has no attachments. */
      if (filesDraft.fileIds.length === 0 || fileList == null) {
        return [];
      }

      const activeFileIds = new Set(filesRef.current.keys());
      const fileIdsToKeep: string[] = [];
      const pendingPastes = { ...filesDraft.pendingPastes };
      const pastesToRecover: PendingTextAttachmentDraft[] = [];

      // Retrieve files stored in localStorage from files in fileList and set them to `setFiles`
      // If a file is found with `temp_file_id`, use `temp_file_id` as a key in `setFiles`
      filesDraft.fileIds.forEach((fileId) => {
        const fileData = fileList?.find((f) => f.file_id === fileId);
        const tempFileData = fileList?.find((f) => f.temp_file_id === fileId);
        const { fileToRecover, fileIdToRecover } = fileData
          ? { fileToRecover: fileData, fileIdToRecover: fileId }
          : {
              fileToRecover: tempFileData,
              fileIdToRecover: (tempFileData?.temp_file_id ?? '') || fileId,
            };

        if (fileToRecover) {
          fileIdsToKeep.push(fileId);
          delete pendingPastes[fileId];
          setFiles((currentFiles) => {
            const updatedFiles = new Map(currentFiles);
            /** The same entry may still be live in the composer — this path also
             * runs when the upload that created it writes the file cache. Layer
             * the persisted record over it instead of replacing it: the local
             * `File`, the blob preview the chip renders from, and the tool
             * resource the upload was staged under exist nowhere on the server
             * record, and `attached` decides whether removing the chip also
             * deletes the file, which a composer-owned upload still needs. */
            const live = updatedFiles.get(fileIdToRecover);
            updatedFiles.set(fileIdToRecover, {
              ...live,
              ...fileToRecover,
              preview: live?.preview ?? fileToRecover.preview,
              progress: 1,
              attached: live ? (live.attached ?? false) : true,
              size: fileToRecover.bytes,
            });
            return updatedFiles;
          });
          return;
        }

        const pendingPaste = pendingPastes[fileId];
        if (pendingPaste && !activeFileIds.has(fileId) && !hasInFlightUpload(fileId)) {
          pastesToRecover.push(pendingPaste);
          delete pendingPastes[fileId];
          return;
        }

        fileIdsToKeep.push(fileId);
      });

      setFilesDraft(
        id,
        { fileIds: fileIdsToKeep, pendingPastes, pendingUploadIds: filesDraft.pendingUploadIds },
        lease,
      );
      return pastesToRecover;
    },
    [fileList, setFiles],
  );

  const restoreText = useCallback(
    (id: string, pendingPastes: PendingTextAttachmentDraft[] = [], lease?: ComposerLease) => {
      const draftText = applyPendingPastesToDraft(getDraft(id, lease) ?? '', pendingPastes);

      if (pendingPastes.length > 0) {
        setDraft({ id, value: draftText, lease });
      }
      setValue('text', draftText);
    },
    [setValue],
  );

  const saveText = useCallback(
    (id: string, lease?: ComposerLease) => {
      if (!textAreaRef?.current) {
        return;
      }
      // Save the draft of the current conversation before switching
      if (textAreaRef.current.value === '' || textAreaRef.current.value.length === 1) {
        clearDraft(id, lease);
      } else {
        setDraft({ id, value: textAreaRef.current.value, lease });
      }
    },
    [textAreaRef],
  );

  useEffect(() => {
    // This useEffect is responsible for setting up and cleaning up the auto-save functionality
    // for the text area input. It saves the text to localStorage with a debounce to prevent
    // excessive writes.
    if (!saveDrafts || conversationId == null || conversationId === '' || composerLease === null) {
      return;
    }

    /** Saves the composer's value AT FLUSH TIME rather than the value captured
     *  when the event fired. A during-run steer/queue consumes the text and
     *  clears the composer programmatically, so a write still in flight would
     *  otherwise land after the submit and restore the just-sent text. */
    const textArea = textAreaRef?.current;
    const saveLatest = () => {
      if (!textArea) return;
      setDraft({
        id: conversationId,
        value: textArea.value,
        lease: composerLease,
      });
    };

    /** Use shorter debounce for saving text (25ms) to capture rapid typing */
    const handleInputFast = debounce(saveLatest, 25);

    /** Use longer debounce for clearing empty values (850ms) to prevent accidental draft loss */
    const handleInputSlow = debounce(saveLatest, 850);

    const eventListener = (e: Event) => {
      const target = e.target as HTMLTextAreaElement;
      const value = target.value;

      /** Cancel any pending operations to avoid conflicts */
      handleInputFast.cancel();
      handleInputSlow.cancel();

      /** If empty, use long delay to prevent accidental clearing
       * Otherwise use short delay to capture rapid typing */
      if (value === '') {
        handleInputSlow();
      } else {
        handleInputFast();
      }
    };

    if (textArea) {
      textArea.addEventListener('input', eventListener);
    }

    return () => {
      if (textArea) {
        textArea.removeEventListener('input', eventListener);
      }
      handleInputFast.flush();
      handleInputSlow.flush();
      handleInputFast.cancel();
      handleInputSlow.cancel();
    };
  }, [conversationId, saveDrafts, textAreaRef, composerLease]);

  const prevConversationIdRef = useRef<string | null>(null);

  useEffect(() => {
    // This useEffect is responsible for saving the current conversation's draft and
    // restoring the new conversation's draft when switching between conversations.
    // It handles both text and file drafts, ensuring that the user's input is preserved
    // across different conversations.

    if (
      (!saveDrafts && !composerLease) ||
      conversationId == null ||
      conversationId === '' ||
      composerLease === null
    ) {
      return;
    }
    if (conversationId === currentConversationId && restoredScope.current === scopeKey) {
      return;
    }

    // clear attachment files when switching conversation
    setFiles(new Map());
    if (composerLease) {
      let mounted = true;
      const previous = previousComposerLease.current;
      const owns = () =>
        mounted && activeScope.current === scopeKey && nativeComposer.isCurrent(composerLease);
      const restore = async () => {
        let lease = composerLease;
        if (
          previous &&
          prevConversationIdRef.current === pendingDraftId &&
          !isAskAnswerDraftId(conversationId) &&
          !isNewConversationDraftId(conversationId) &&
          conversationId !== pendingDraftId
        ) {
          await nativeComposer.replay([previous.target, composerLease.target]);
          if (!owns() || !nativeComposer.isCurrent(previous)) return;
          await nativeComposer.move(previous, composerLease);
          if (!isLeafSessionCurrent(composerLease.session)) return;
          previousComposerLease.current = nativeComposer.capture(composerLease.target);
          prevConversationIdRef.current = conversationId;
          if (!mounted || activeScope.current !== scopeKey) return;
          lease = nativeComposer.capture(composerLease.target);
        }
        if (!mounted || !nativeComposer.isCurrent(lease)) return;
        restoreText(conversationId, restoreFiles(conversationId, lease), lease);
        previousComposerLease.current = lease;
        prevConversationIdRef.current = conversationId;
        restoredScope.current = scopeKey;
        setCurrentConversationId(conversationId);
      };
      void restore().catch((error: unknown) => {
        console.error('Owned composer recovery failed', error);
      });
      return () => {
        mounted = false;
      };
    }

    /** The key the attachments live under once the pending draft has been moved. A move that
     * storage refuses leaves them behind, and recovery has to read them where they still are. */
    let filesDraftId = conversationId;

    try {
      // Check for transition from PENDING_CONVO to a valid conversationId.
      // An ask-answer key is excluded: it is a temporary overlay, not the
      // pending draft's destination — migrating would delete the very draft
      // the answer-phase swap-back is supposed to restore.
      if (
        prevConversationIdRef.current === pendingDraftId &&
        conversationId !== pendingDraftId &&
        !isAskAnswerDraftId(conversationId) &&
        !isNewConversationDraftId(conversationId) &&
        conversationId.length > 3
      ) {
        // Move the pending text draft to the new conversationId, falling back to the current
        // text area value when there was no pending draft to carry over
        if (!migrateTextDraft(pendingDraftId, conversationId) && textAreaRef?.current?.value) {
          setDraft({ id: conversationId, value: textAreaRef.current.value });
        }
        filesDraftId = migrateFilesDraft(pendingDraftId, conversationId);
      } else if (currentConversationId != null && currentConversationId) {
        saveText(currentConversationId);
      }

      const pendingPastes = restoreFiles(filesDraftId);
      restoreText(conversationId, pendingPastes);
    } catch (e) {
      console.error(e);
    }

    prevConversationIdRef.current = conversationId;
    setCurrentConversationId(conversationId);
    restoredScope.current = scopeKey;
  }, [
    currentConversationId,
    conversationId,
    pendingDraftId,
    restoreFiles,
    textAreaRef,
    restoreText,
    saveDrafts,
    saveText,
    setFiles,
    composerLease,
    scopeKey,
  ]);

  useEffect(() => {
    if (
      !saveDrafts ||
      conversationId == null ||
      conversationId === '' ||
      currentConversationId !== conversationId ||
      fileList == null ||
      composerLease === null
    ) {
      return;
    }

    const pendingPastes = restoreFiles(conversationId, composerLease);
    if (pendingPastes.length > 0) {
      restoreText(conversationId, pendingPastes, composerLease);
    }
  }, [
    conversationId,
    currentConversationId,
    fileList,
    restoreFiles,
    restoreText,
    saveDrafts,
    composerLease,
  ]);

  useEffect(() => {
    // This useEffect is responsible for saving or removing the current conversation's file drafts
    // in localStorage whenever the file attachments change.
    // It ensures that the file drafts are kept up-to-date and can be restored
    // when the conversation is revisited.

    if (
      !saveDrafts ||
      conversationId == null ||
      conversationId === '' ||
      currentConversationId !== conversationId ||
      composerLease === null
    ) {
      return;
    }

    const existingDraft = getFilesDraft(conversationId, composerLease);
    const pendingFileIds = Object.keys(existingDraft.pendingPastes);
    const persistedFileIds = composerLease
      ? fileIds.map((id) => {
          const file = files.get(id);
          return file?.progress === 1 && file.file_id ? file.file_id : id;
        })
      : fileIds;
    const draftFileIds = [
      ...persistedFileIds,
      ...pendingFileIds.filter((fileId) => !fileIds.includes(fileId)),
    ];
    setFilesDraft(
      conversationId,
      {
        fileIds: draftFileIds,
        pendingPastes: existingDraft.pendingPastes,
        ...(composerLease
          ? { pendingUploadIds: fileIds.filter((id) => files.get(id)?.progress !== 1) }
          : {}),
      },
      composerLease,
    );
  }, [conversationId, saveDrafts, currentConversationId, fileIds, files, composerLease]);
  if (
    composerLease &&
    (currentConversationId !== conversationId || restoredScope.current !== scopeKey)
  )
    return null;
  return composerLease;
};
