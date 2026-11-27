import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ChevronRight,
  Check,
  ListTodo,
  Mail,
  MessageCircle,
  Files,
  Search,
  UserRound,
  X,
} from 'lucide-react';
import {
  Button,
  Input,
  OGDialog as Dialog,
  OGDialogContent as DialogContent,
  OGDialogTitle as DialogTitle,
} from '@librechat/client';
import type { WhatsAppCompanyContact } from 'librechat-data-provider';
import type { LeafSessionLifetime } from '../../../../data-provider/Leaf/session';
import type { SelectedReference } from '../../Selection/work';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '../../../../data-provider/Leaf/session';
import { useWhatsAppAccounts, useWhatsAppChats } from '../../../../data-provider/Leaf/whatsapp';
import { useWhatsAppCompanyContacts } from '../../../../data-provider/Leaf/companyContacts';
import { useCommunityResidents } from '../../../../data-provider/Leaf/communityResidents';
import { useCommunityContacts } from '../../../../data-provider/Leaf/communityContacts';
import { whatsappChatSourcePath } from '../../../../data-provider/Leaf/contactChat';
import { useOptionalLeafLifecycle } from '../../../../data-provider/Leaf/provider';
import { MAX_WHATSAPP_REPLY_RECIPIENTS, referenceKey } from '../../Selection/work';
import { useLeafConversationRoom } from '../../../../data-provider/Leaf/hooks';
import { useWorkOrderSearch } from '../../../../data-provider/Leaf/workorders';
import { useLeafSystemWorkTasks } from '../../../../data-provider/Leaf/system';
import { useWhatsAppContacts } from '../../../../data-provider/Leaf/contacts';
import { currentContext } from '../../../../data-provider/Leaf/context';
import { MAX_SELECTED_REFERENCES } from '../../Selection/context';
import { useAuthContext } from '../../../../hooks/AuthContext';
import { displayReferenceName } from '../../Selection/work';
import { useWorkSelection } from '../../Selection/context';
import useLocalize from '../../../../hooks/useLocalize';
import SearchSourcePreview from './SearchSourcePreview';
import EmailSearch from './EmailSearch';
import FilexFilePicker from './FilexFilePicker';

type Tab = 'all' | 'contacts' | 'tasks' | 'whatsapp' | 'email' | 'filex';
type OrderPage = { scope: string; offset: number; snapshotToken?: string };

export default function SearchAndAttachDialog({
  open,
  onOpenChange,
  conversationId,
  onReferencesSelected,
  onTextSelected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId?: string;
  onReferencesSelected: (references: SelectedReference[]) => void;
  onTextSelected?: (text: string) => void;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const searchId = useId().replace(/:/g, '');
  const { user } = useAuthContext();
  const lifecycle = useOptionalLeafLifecycle();
  const accountId = lifecycle?.accountId ?? '';
  const context = lifecycle?.context.data;
  const persisted = !!conversationId && conversationId !== 'new';
  const roomQuery = useLeafConversationRoom(
    accountId,
    conversationId,
    open && !!context && !lifecycle?.context.locked,
  );
  let room = context?.room;
  if (persisted) {
    room = roomQuery.error ? null : (roomQuery.data ?? null);
  }
  const view = context ? currentContext({ ...context, room: room ?? null }) : null;
  const groupId =
    view?.room?.state === 'READY' && view.room.type === 'single'
      ? view.room.groupIds[0]
      : undefined;
  const [requestedTab, setTab] = useState<Tab>('all');
  const tabsScroll = useRef<HTMLDivElement>(null);
  const [hasMoreTabs, setHasMoreTabs] = useState(false);
  const updateTabOverflow = useCallback(() => {
    const element = tabsScroll.current;
    setHasMoreTabs(!!element && element.scrollLeft + element.clientWidth < element.scrollWidth - 1);
  }, []);
  const emailUserId = user?.provider === 'leaf' ? user.id : undefined;
  const canBrowseFilex = !!groupId && !lifecycle?.context.locked && !!user?.id;
  const tab =
    (requestedTab === 'email' && !emailUserId) || (requestedTab === 'filex' && !canBrowseFilex)
      ? 'all'
      : requestedTab;
  const [query, setQuery] = useState('');
  const [selectionError, setSelectionError] = useState<
    'scope' | 'whatsapp_limit' | 'selection_limit' | 'editor_blocked' | 'unavailable' | null
  >(null);
  const selection = useWorkSelection();
  const [pendingReferences, setPendingReferences] = useState<SelectedReference[]>([]);
  const [orderPage, setOrderPage] = useState<OrderPage>({ scope: '', offset: 0 });
  const [taskPage, setTaskPage] = useState<OrderPage>({ scope: '', offset: 0 });
  const pendingSession = useRef<LeafSessionLifetime | null>(null);
  useEffect(
    () =>
      subscribeLeafSession(() => {
        pendingSession.current = null;
        setPendingReferences([]);
      }),
    [],
  );
  const [sourcePreview, setSourcePreview] = useState<SelectedReference | null>(null);
  const resultsPanel = useRef<HTMLDivElement>(null);
  const previewReturn = useRef<{ key: string; scrollTop: number } | null>(null);
  const openPreview = (reference: SelectedReference) => {
    previewReturn.current = {
      key: referenceKey(reference),
      scrollTop: resultsPanel.current?.scrollTop ?? 0,
    };
    setSourcePreview(reference);
  };
  useLayoutEffect(() => {
    if (sourcePreview || !open || !previewReturn.current || !resultsPanel.current) return;
    const previous = previewReturn.current;
    const panel = resultsPanel.current;
    previewReturn.current = null;
    panel.scrollTop = previous.scrollTop;
    const button = [...panel.querySelectorAll<HTMLButtonElement>('[data-preview-key]')].find(
      (element) => element.dataset.previewKey === previous.key,
    );
    button?.focus({ preventScroll: true });
  }, [open, sourcePreview]);
  const retirePendingOrders = useCallback((id: string) => {
    setPendingReferences((current) =>
      current.filter((item) => item.kind !== 'work_order' || item.groupId !== id),
    );
  }, []);
  const tabButtons = useRef<Record<Tab, HTMLButtonElement | null>>({
    all: null,
    contacts: null,
    tasks: null,
    whatsapp: null,
    email: null,
    filex: null,
  });
  const changeOpen = (next: boolean) => {
    if (!next) {
      setSelectionError(null);
      setPendingReferences([]);
      setSourcePreview(null);
      previewReturn.current = null;
    }
    onOpenChange(next);
  };

  const togglePending = (reference: SelectedReference) => {
    if (reference.kind !== 'whatsapp_chat') {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) {
        setSelectionError('unavailable');
        return;
      }
      pendingSession.current = session;
    }
    setSelectionError(null);
    setPendingReferences((current) => {
      const key = referenceKey(reference);
      return current.some((item) => referenceKey(item) === key)
        ? current.filter((item) => referenceKey(item) !== key)
        : [...current, reference];
    });
  };

  const chooseResult = (reference: SelectedReference) => {
    if (pendingReferences.length > 0) {
      togglePending(reference);
      return;
    }
    choose(reference);
  };

  const addPending = () => {
    if (!selection || pendingReferences.length === 0) {
      setSelectionError('unavailable');
      return;
    }
    if (
      pendingReferences.some((item) => item.kind !== 'whatsapp_chat') &&
      (!pendingSession.current || !isLeafSessionCurrent(pendingSession.current))
    ) {
      setPendingReferences([]);
      setSelectionError('unavailable');
      return;
    }
    const current = selection.references;
    const additions = pendingReferences.filter(
      (candidate) => !current.some((item) => referenceKey(item) === referenceKey(candidate)),
    );
    const workScope =
      current.find((item) => item.kind !== 'whatsapp_chat') ??
      additions.find((item) => item.kind !== 'whatsapp_chat');
    const chatScope =
      current.find((item) => item.kind === 'whatsapp_chat') ??
      additions.find((item) => item.kind === 'whatsapp_chat');
    if (
      additions.some(
        (item) => item.kind !== 'whatsapp_chat' && workScope?.groupId !== item.groupId,
      ) ||
      additions.some(
        (item) =>
          item.kind === 'whatsapp_chat' &&
          chatScope?.kind === 'whatsapp_chat' &&
          chatScope.accountId !== item.accountId,
      )
    ) {
      setSelectionError('scope');
      return;
    }
    if (current.length + additions.length > MAX_SELECTED_REFERENCES) {
      setSelectionError('selection_limit');
      return;
    }
    if (
      current.filter((item) => item.kind === 'whatsapp_chat').length +
        additions.filter((item) => item.kind === 'whatsapp_chat').length >
      MAX_WHATSAPP_REPLY_RECIPIENTS
    ) {
      setSelectionError('whatsapp_limit');
      return;
    }
    const blockedEditor = pendingReferences.find(
      (item) => selection.activeEditorKey === referenceKey(item) && selection.editorDirty,
    );
    if (blockedEditor) {
      setSelectionError('editor_blocked');
      return;
    }
    additions.forEach((reference) => selection.toggle(reference));
    if (additions.length > 0) onReferencesSelected(additions);
    changeOpen(false);
  };

  const choose = (reference: SelectedReference) => {
    if (!selection) {
      setSelectionError('unavailable');
      return;
    }
    const references = selection?.references ?? [];
    const isSelected = references.some((item) => referenceKey(item) === referenceKey(reference));
    const existingWork = references.find((item) => item.kind !== 'whatsapp_chat');
    const existingChat = references.find((item) => item.kind === 'whatsapp_chat');
    if (
      isSelected &&
      selection.activeEditorKey === referenceKey(reference) &&
      selection.editorDirty
    ) {
      setSelectionError('editor_blocked');
      return;
    }
    if (
      (reference.kind !== 'whatsapp_chat' &&
        existingWork &&
        existingWork.groupId !== reference.groupId) ||
      (reference.kind === 'whatsapp_chat' &&
        existingChat?.kind === 'whatsapp_chat' &&
        existingChat.accountId !== reference.accountId)
    ) {
      setSelectionError('scope');
      return;
    }
    if (!isSelected && references.length >= MAX_SELECTED_REFERENCES) {
      setSelectionError('selection_limit');
      return;
    }
    if (
      !isSelected &&
      reference.kind === 'whatsapp_chat' &&
      references.filter((item) => item.kind === 'whatsapp_chat').length >=
        MAX_WHATSAPP_REPLY_RECIPIENTS
    ) {
      setSelectionError('whatsapp_limit');
      return;
    }
    if (isSelected) {
      selection.toggle(reference);
      changeOpen(false);
      return;
    }
    selection.toggle(reference);
    onReferencesSelected([reference]);
    changeOpen(false);
  };
  let selectionErrorMessage: string | undefined;
  switch (selectionError) {
    case 'scope':
      selectionErrorMessage = localize('com_ui_leaf_search_scope_conflict');
      break;
    case 'whatsapp_limit':
      selectionErrorMessage = localize('com_ui_leaf_whatsapp_recipient_limit', {
        count: MAX_WHATSAPP_REPLY_RECIPIENTS,
      });
      break;
    case 'selection_limit':
      selectionErrorMessage = localize('com_ui_leaf_search_selection_limit', {
        count: MAX_SELECTED_REFERENCES,
      });
      break;
    case 'editor_blocked':
      selectionErrorMessage = localize('com_ui_leaf_work_editor_switch_blocked');
      break;
    case 'unavailable':
      selectionErrorMessage = localize('com_ui_leaf_search_selection_unavailable');
      break;
  }
  const tabs: { id: Tab; label: string; Icon: typeof Search }[] = [
    { id: 'all', label: localize('com_ui_all_proper'), Icon: Search },
    { id: 'contacts', label: localize('com_ui_leaf_search_contacts'), Icon: UserRound },
    { id: 'tasks', label: localize('com_ui_leaf_search_tasks'), Icon: ListTodo },
    { id: 'whatsapp', label: localize('com_ui_leaf_search_whatsapp'), Icon: MessageCircle },
  ];
  if (emailUserId) {
    tabs.push({ id: 'email', label: localize('com_ui_email_title'), Icon: Mail });
  }
  if (canBrowseFilex) {
    tabs.push({ id: 'filex', label: localize('com_ui_filex_files'), Icon: Files });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const element = tabsScroll.current;
    if (!element) return;
    updateTabOverflow();
    const observer = new ResizeObserver(updateTabOverflow);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, emailUserId, updateTabOverflow]);
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && sourcePreview) {
            setSourcePreview(null);
            return;
          }
          changeOpen(next);
        }}
      >
        <DialogContent
          showCloseButton={false}
          className={`max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] overflow-hidden p-0 sm:max-h-[calc(100dvh-2rem)] ${sourcePreview ? 'h-[min(90dvh,52rem)] max-w-3xl' : 'max-w-2xl'}`}
          aria-describedby={undefined}
        >
          <div
            hidden={!!sourcePreview}
            className={`bg-surface-dialog text-text-primary border-border-light high-contrast:border high-contrast:border-solid high-contrast:border-border-medium high-contrast:shadow-none rounded-theme-surface max-h-[calc(100dvh-1rem)] w-full flex-col gap-3 overflow-hidden border-(length:--theme-dialog-stroke) p-4 shadow-2xl sm:max-h-[calc(100dvh-2rem)] sm:p-5 ${sourcePreview ? 'hidden' : 'flex'}`}
          >
            <div className="border-border-light flex items-center justify-between gap-3 border-b pb-3">
              <div className="flex items-center gap-2.5">
                <span className="bg-surface-secondary text-text-secondary flex size-9 items-center justify-center rounded-xl">
                  <Search className="size-4" aria-hidden="true" />
                </span>
                {!sourcePreview && (
                  <DialogTitle>{localize('com_ui_leaf_search_attach')}</DialogTitle>
                )}
              </div>
              <Button
                variant="ghost"
                size="icon"
                aria-label={localize('com_ui_close')}
                onClick={() => changeOpen(false)}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </div>
            <div className="border-border-medium bg-surface-primary focus-within:border-border-heavy flex min-h-12 items-center gap-3 rounded-xl border px-3 shadow-sm transition-colors">
              <Search className="text-text-secondary size-4 shrink-0" aria-hidden="true" />
              <Input
                role="searchbox"
                aria-label={localize('com_ui_leaf_search_placeholder')}
                placeholder={localize('com_ui_leaf_search_placeholder')}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="relative min-w-0">
              <div
                ref={tabsScroll}
                onScroll={updateTabOverflow}
                className="flex gap-1 overflow-x-auto pb-1"
                role="tablist"
                aria-label={localize('com_ui_leaf_search_attach')}
              >
                {tabs.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    id={`${searchId}-tab-${id}`}
                    ref={(element) => {
                      tabButtons.current[id] = element;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={tab === id}
                    aria-controls={`${searchId}-results`}
                    tabIndex={tab === id ? 0 : -1}
                    onClick={() => setTab(id)}
                    onKeyDown={(event) => {
                      const currentIndex = tabs.findIndex((entry) => entry.id === tab);
                      let nextIndex: number | undefined;
                      if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % tabs.length;
                      if (event.key === 'ArrowLeft')
                        nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
                      if (event.key === 'Home') nextIndex = 0;
                      if (event.key === 'End') nextIndex = tabs.length - 1;
                      if (nextIndex === undefined) return;
                      event.preventDefault();
                      const nextTab = tabs[nextIndex].id;
                      setTab(nextTab);
                      tabButtons.current[nextTab]?.focus();
                    }}
                    className={`flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5 text-sm transition-colors ${tab === id ? 'bg-surface-secondary text-text-primary font-medium' : 'text-text-secondary hover:bg-surface-hover'}`}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    {label}
                  </button>
                ))}
              </div>
              {hasMoreTabs && (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={localize('com_ui_leaf_search_more_categories')}
                  className="absolute top-0 right-0"
                  onClick={() => tabsScroll.current?.scrollBy({ left: 180 })}
                >
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Button>
              )}
            </div>
            <div
              id={`${searchId}-results`}
              role="tabpanel"
              aria-labelledby={`${searchId}-tab-${tab}`}
              ref={resultsPanel}
              className="border-border-medium bg-surface-primary min-h-32 flex-1 overflow-y-auto rounded-xl border shadow-sm"
              aria-live="polite"
            >
              {selectionErrorMessage && (
                <p role="alert" className="text-text-secondary px-3 pt-2 text-sm">
                  {selectionErrorMessage}
                </p>
              )}
              {open && emailUserId && (
                <div hidden={(tab !== 'all' && tab !== 'email') || !query.trim()}>
                  <SearchCategory title={localize('com_ui_email_title')} Icon={Mail}>
                    <EmailSearch
                      userId={emailUserId}
                      query={tab === 'all' || tab === 'email' ? query : ''}
                    />
                  </SearchCategory>
                </div>
              )}
              {tab === 'filex' && open && canBrowseFilex && groupId && user?.id && (
                <FilexFilePicker
                  key={groupId}
                  groupId={groupId}
                  userId={user.id}
                  enabled={!lifecycle?.context.locked}
                  query={query}
                  onSelect={(text) => {
                    onTextSelected?.(text);
                    changeOpen(false);
                  }}
                />
              )}
              {tab !== 'email' && tab !== 'filex' && (query.trim().length > 0 || tab === 'contacts') && (
                <>
                  {tab === 'all' && (
                    <div className="divide-y">
                      <SearchCategory
                        title={localize('com_ui_leaf_search_contacts')}
                        Icon={UserRound}
                      >
                        <ContactResults
                          userId={user?.id ?? ''}
                          groupId={groupId}
                          query={query}
                          onChoose={chooseResult}
                          pendingReferences={pendingReferences}
                          onTogglePending={togglePending}
                        />
                        <ResidentLookup
                          userId={user?.id ?? ''}
                          groupId={groupId}
                          onChoose={chooseResult}
                          pendingReferences={pendingReferences}
                          onTogglePending={togglePending}
                        />
                      </SearchCategory>
                      <SearchCategory title={localize('com_ui_leaf_search_tasks')} Icon={ListTodo}>
                        <TaskResults
                          key={`${groupId ?? ''}:${query}`}
                          userId={accountId}
                          groupId={groupId}
                          query={query}
                          onChoose={chooseResult}
                          pendingReferences={pendingReferences}
                          onTogglePending={togglePending}
                          onPreview={openPreview}
                          page={taskPage}
                          onPageChange={setTaskPage}
                        />
                      </SearchCategory>
                      <SearchCategory
                        title={localize('com_ui_leaf_work_type_work_order')}
                        Icon={ListTodo}
                      >
                        <WorkOrderResults
                          key={`${groupId ?? ''}:${query}`}
                          userId={accountId}
                          groupId={groupId}
                          query={query}
                          onChoose={chooseResult}
                          pendingReferences={pendingReferences}
                          onTogglePending={togglePending}
                          onPreview={openPreview}
                          page={orderPage}
                          onPageChange={setOrderPage}
                          onSnapshotChanged={retirePendingOrders}
                        />
                      </SearchCategory>
                      <SearchCategory
                        title={localize('com_ui_leaf_search_whatsapp')}
                        Icon={MessageCircle}
                      >
                        <WhatsAppResults
                          onPreview={openPreview}
                          userId={user?.id ?? ''}
                          query={query}
                          onChoose={chooseResult}
                          pendingReferences={pendingReferences}
                          onTogglePending={togglePending}
                        />
                      </SearchCategory>
                    </div>
                  )}
                  {tab === 'contacts' && (
                    <>
                      <ContactResults
                        userId={user?.id ?? ''}
                        groupId={groupId}
                        query={query}
                        onChoose={chooseResult}
                        pendingReferences={pendingReferences}
                        onTogglePending={togglePending}
                        showEmpty
                      />
                      <ResidentLookup
                        userId={user?.id ?? ''}
                        groupId={groupId}
                        onChoose={chooseResult}
                        pendingReferences={pendingReferences}
                        onTogglePending={togglePending}
                      />
                    </>
                  )}
                  {tab === 'tasks' && (
                    <>
                      <SearchCategory title={localize('com_ui_leaf_search_tasks')} Icon={ListTodo}>
                        <TaskResults
                          key={`${groupId ?? ''}:${query}`}
                          userId={accountId}
                          groupId={groupId}
                          query={query}
                          onChoose={chooseResult}
                          pendingReferences={pendingReferences}
                          onTogglePending={togglePending}
                          onPreview={openPreview}
                          page={taskPage}
                          onPageChange={setTaskPage}
                          showEmpty
                        />
                      </SearchCategory>
                      <SearchCategory
                        title={localize('com_ui_leaf_work_type_work_order')}
                        Icon={ListTodo}
                      >
                        <WorkOrderResults
                          key={`${groupId ?? ''}:${query}`}
                          userId={accountId}
                          groupId={groupId}
                          query={query}
                          onChoose={chooseResult}
                          pendingReferences={pendingReferences}
                          onTogglePending={togglePending}
                          onPreview={openPreview}
                          page={orderPage}
                          onPageChange={setOrderPage}
                          onSnapshotChanged={retirePendingOrders}
                          showEmpty
                        />
                      </SearchCategory>
                    </>
                  )}
                  {tab === 'whatsapp' && (
                    <WhatsAppResults
                      onPreview={openPreview}
                      userId={user?.id ?? ''}
                      query={query}
                      onChoose={chooseResult}
                      pendingReferences={pendingReferences}
                      onTogglePending={togglePending}
                      showEmpty
                    />
                  )}
                </>
              )}
            </div>
            {tab !== 'email' && tab !== 'filex' && pendingReferences.length > 0 && (
              <div className="border-border-light flex shrink-0 items-center justify-between gap-3 border-t pt-3">
                <span className="text-text-secondary text-sm" aria-live="polite">
                  {pendingReferences.length}
                </span>
                <Button type="button" onClick={addPending}>
                  {localize('com_ui_add')} ({pendingReferences.length})
                </Button>
              </div>
            )}
          </div>
          {sourcePreview && (
            <SearchSourcePreview
              reference={sourcePreview}
              onClose={() => setSourcePreview(null)}
              onOpenSource={() => {
                changeOpen(false);
                if (sourcePreview.kind === 'whatsapp_chat') {
                  navigate(whatsappChatSourcePath(sourcePreview.accountId, sourcePreview.chatId));
                  return;
                }
                const section = sourcePreview.kind === 'task' ? 'tasks' : 'work-orders';
                navigate(
                  `/${section}/${encodeURIComponent(sourcePreview.groupId)}/${sourcePreview.id}?view=details`,
                );
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function SearchCategory({
  title,
  Icon,
  children,
}: {
  title: string;
  Icon: typeof UserRound;
  children: React.ReactNode;
}) {
  return (
    <section className="py-2">
      <h3 className="text-text-secondary flex items-center gap-2 px-3 py-2 text-xs font-semibold tracking-wide uppercase">
        <Icon className="size-4" aria-hidden="true" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function SearchResultRow({
  reference,
  pendingReferences,
  onChoose,
  onTogglePending,
  onPreview,
  children,
}: {
  reference: SelectedReference;
  pendingReferences: SelectedReference[];
  onChoose: (reference: SelectedReference) => void;
  onTogglePending: (reference: SelectedReference) => void;
  onPreview?: (reference: SelectedReference) => void;
  children: React.ReactNode;
}) {
  const localize = useLocalize();
  const checked = pendingReferences.some((item) => referenceKey(item) === referenceKey(reference));
  const label = displayReferenceName(reference.label);
  return (
    <div className="hover:bg-surface-hover flex items-center gap-2 px-2 py-1">
      <button
        type="button"
        aria-label={`${localize('com_ui_select')} ${label}`}
        aria-pressed={checked}
        onClick={() => onTogglePending(reference)}
        className={`border-border-medium flex size-6 shrink-0 items-center justify-center rounded-md border transition-colors ${checked ? 'bg-surface-secondary text-text-primary' : 'bg-surface-primary hover:text-text-secondary text-transparent'}`}
      >
        <Check className="size-4" aria-hidden="true" />
      </button>
      <button
        type="button"
        className="min-w-0 flex-1 rounded px-1 py-2 text-left"
        onClick={() => onChoose(reference)}
      >
        {children}
      </button>
      {onPreview && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`${localize('com_ui_leaf_search_preview_source')}: ${label}`}
          title={localize('com_ui_leaf_search_preview_source')}
          data-preview-key={referenceKey(reference)}
          onClick={() => onPreview(reference)}
          className="size-10 shrink-0"
        >
          <ArrowRight className="size-4" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
}

function ContactResults({
  userId,
  groupId,
  query,
  onChoose,
  pendingReferences,
  onTogglePending,
  showEmpty = false,
}: {
  userId: string;
  groupId?: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
  pendingReferences: SelectedReference[];
  onTogglePending: (reference: SelectedReference) => void;
  showEmpty?: boolean;
}) {
  const localize = useLocalize();
  const contacts = useCommunityContacts(userId, groupId ?? '');
  const term = query.trim().normalize('NFKC').toLocaleLowerCase();
  const phoneTerm = /^[+\d\s().-]+$/.test(term) ? term.replace(/\D/g, '') : '';
  const matches = useMemo(
    () =>
      (contacts.data?.items ?? []).filter(
        (contact) =>
          [
            contact.legalName,
            contact.email,
            contact.phone,
            ...contact.roles.map((role) => role.name),
          ].some((value) => value?.normalize('NFKC').toLocaleLowerCase().includes(term)) ||
          (phoneTerm.length > 0 &&
            contact.phone?.normalize('NFKC').replace(/\D/g, '').includes(phoneTerm) === true),
      ),
    [contacts.data?.items, term, phoneTerm],
  );
  if (!groupId)
    return (
      <p className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_group_required')}
      </p>
    );
  if (contacts.isLoading)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (contacts.isSyncing)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_contacts_community_syncing')}
      </p>
    );
  if (contacts.syncError)
    return (
      <div className="space-y-2 p-4">
        <p role="alert" className="text-sm">
          {localize('com_ui_contacts_community_sync_error')}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={contacts.isSyncing}
          onClick={contacts.startSync}
        >
          {localize('com_ui_contacts_community_sync')}
        </Button>
      </div>
    );
  if (contacts.missing)
    return (
      <div className="space-y-2 p-4">
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_contacts_community_missing')}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={contacts.isSyncing}
          onClick={contacts.startSync}
        >
          {localize(
            contacts.isSyncing
              ? 'com_ui_contacts_community_syncing'
              : 'com_ui_contacts_community_sync',
          )}
        </Button>
      </div>
    );
  if (contacts.error)
    return (
      <div className="space-y-2 p-4">
        <p role="alert" className="text-sm">
          {localize('com_ui_leaf_search_failed')}
        </p>
        <Button variant="outline" size="sm" onClick={() => void contacts.retry()}>
          {localize('com_ui_retry')}
        </Button>
      </div>
    );
  const snapshotScope = contacts.data && (
    <p className="text-text-secondary px-3 py-2 text-xs">
      {localize('com_ui_contacts_community_bounded')} {contacts.data.sourceLimit}
    </p>
  );
  if (!matches.length)
    return showEmpty ? (
      <>
        {snapshotScope}
        <p role="status" className="text-text-secondary p-4 text-sm">
          {localize('com_ui_leaf_search_no_results')}
        </p>
      </>
    ) : null;
  return (
    <>
      {snapshotScope}
      <ul className="divide-y">
        {matches.map((contact) => {
          const name =
            displayReferenceName(contact.legalName ?? '') ||
            localize('com_ui_leaf_work_type_group_user');
          const reference: SelectedReference = {
            kind: 'group_user',
            groupId: contact.groupId,
            id: Number(contact.leafUserId),
            sourceId: contact.leafUserId,
            label: name,
          };
          return (
            <li key={contact.leafUserId}>
              <SearchResultRow
                reference={reference}
                pendingReferences={pendingReferences}
                onChoose={onChoose}
                onTogglePending={onTogglePending}
              >
                <span className="block font-medium">{name}</span>
                <span className="text-text-secondary block text-xs">
                  {[contact.email, contact.phone, contact.roles.map((role) => role.name).join(', ')]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </SearchResultRow>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function ResidentLookup({
  userId,
  groupId,
  onChoose,
  pendingReferences,
  onTogglePending,
}: {
  userId: string;
  groupId?: string;
  onChoose: (reference: SelectedReference) => void;
  pendingReferences: SelectedReference[];
  onTogglePending: (reference: SelectedReference) => void;
}) {
  const localize = useLocalize();
  const residents = useCommunityResidents(userId, groupId ?? '');
  const [unit, setUnit] = useState('');
  const [searchedUnit, setSearchedUnit] = useState('');

  const search = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const exactUnit = unit.trim();
    if (!groupId || !exactUnit || residents.isSearching) return;
    setSearchedUnit(exactUnit);
    residents.search(exactUnit);
  };

  const result =
    unit.trim() === searchedUnit && residents.data?.unitId === searchedUnit
      ? residents.data
      : undefined;
  const resultError =
    !residents.isSearching && residents.error !== null && unit.trim() === searchedUnit;

  return (
    <section className="border-border-light border-t px-3 py-3">
      <h3 className="font-medium">{localize('com_ui_contacts_residents_title')}</h3>
      <p className="text-text-secondary py-2 text-xs">
        {localize('com_ui_contacts_residents_help')}
      </p>
      {!groupId ? (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_leaf_search_group_required')}
        </p>
      ) : (
        <form className="flex flex-wrap gap-2" onSubmit={search}>
          <Input
            className="min-w-0 flex-1"
            aria-label={localize('com_ui_contacts_residents_unit')}
            placeholder={localize('com_ui_contacts_residents_unit')}
            maxLength={100}
            disabled={residents.isSearching}
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={!unit.trim() || residents.isSearching}>
            {localize('com_ui_contacts_residents_search')}
          </Button>
        </form>
      )}
      {residents.isSearching && (
        <p role="status" className="text-text-secondary py-2 text-sm">
          {localize('com_ui_contacts_residents_searching')}
        </p>
      )}
      {resultError && (
        <div className="flex flex-wrap items-center gap-2 py-2">
          <p role="alert" className="text-sm">
            {localize('com_ui_contacts_residents_error')}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={residents.isSearching}
            onClick={() => residents.search(searchedUnit)}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {result && (
        <>
          <p role="status" className="text-text-secondary py-2 text-xs">
            {localize('com_ui_contacts_residents_bounded')} {result.sourceLimit}
          </p>
          {result.items.length === 0 ? (
            <p role="status" className="text-text-secondary p-2 text-sm">
              {localize('com_ui_contacts_residents_empty')}
            </p>
          ) : (
            <ul className="divide-y">
              {result.items.map((resident) => {
                const name =
                  displayReferenceName(resident.name ?? '') ||
                  localize('com_ui_contacts_community_not_provided');
                const roles = [
                  resident.isOwner && localize('com_ui_contacts_residents_owner'),
                  resident.isTenant && localize('com_ui_contacts_residents_tenant'),
                ]
                  .filter(Boolean)
                  .join(', ');
                const label = [name, result.unitId, roles].filter(Boolean).join(' · ');
                const reference: SelectedReference = {
                  kind: 'resident',
                  groupId: result.groupId,
                  id: Number(resident.memberId),
                  houseId: Number(resident.houseId),
                  sourceId: resident.memberId,
                  label,
                };
                return (
                  <li key={resident.memberId}>
                    <SearchResultRow
                      reference={reference}
                      pendingReferences={pendingReferences}
                      onChoose={onChoose}
                      onTogglePending={onTogglePending}
                    >
                      <span className="block font-medium">{name}</span>
                      <span className="text-text-secondary block text-xs">
                        {[result.unitId, resident.phone, roles].filter(Boolean).join(' · ')}
                      </span>
                    </SearchResultRow>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function TaskResults({
  userId,
  groupId,
  query,
  onChoose,
  pendingReferences,
  onTogglePending,
  onPreview,
  page,
  onPageChange,
  showEmpty = false,
}: {
  userId: string;
  groupId?: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
  pendingReferences: SelectedReference[];
  onTogglePending: (reference: SelectedReference) => void;
  onPreview: (reference: SelectedReference) => void;
  page: OrderPage;
  onPageChange: (page: OrderPage) => void;
  showEmpty?: boolean;
}) {
  const localize = useLocalize();
  const scope = JSON.stringify([
    userId,
    captureLeafSession(userId).generation,
    groupId,
    query.trim(),
  ]);
  const offset = page.scope === scope ? page.offset : 0;
  const setOffset = (value: number) => onPageChange({ scope, offset: value });
  const tasks = useLeafSystemWorkTasks(userId, groupId, query.trim(), offset, undefined, 'all');
  if (!groupId)
    return (
      <p className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_group_required')}
      </p>
    );
  if (tasks.isLoading)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (tasks.error)
    return (
      <p role="alert" className="p-4 text-sm">
        {localize('com_ui_leaf_search_failed')}
      </p>
    );
  const rows = tasks.data?.tasks ?? [];
  if (!rows.length) {
    if (offset > 0) {
      return (
        <div className="flex items-center justify-between border-t p-2 text-sm">
          <Button variant="outline" size="sm" onClick={() => setOffset(Math.max(0, offset - 25))}>
            {localize('com_ui_previous')}
          </Button>
          <p role="status" className="text-text-secondary">
            {localize('com_ui_leaf_search_no_results')}
          </p>
        </div>
      );
    }
    return showEmpty ? (
      <p role="status" className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_no_results')}
      </p>
    ) : null;
  }
  return (
    <>
      <ul className="divide-y">
        {rows.map((task) => {
          const reference: SelectedReference = {
            kind: 'task',
            groupId: task.group_id,
            id: task.task_id,
            sourceId: `system:task:${task.task_id}`,
            scope: 'authorized_group_system_captures',
            label:
              task.name?.trim() ||
              localize('com_ui_leaf_work_task_id', { id: String(task.task_id) }),
          };
          return (
            <li key={task.task_id}>
              <SearchResultRow
                reference={reference}
                pendingReferences={pendingReferences}
                onChoose={onChoose}
                onTogglePending={onTogglePending}
                onPreview={onPreview}
              >
                <span className="block font-medium">
                  {task.name || localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}
                </span>
                <span className="text-text-secondary block text-xs">
                  #{task.task_id}
                  {task.status ? ` · ${task.status}` : ''}
                </span>
              </SearchResultRow>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between border-t p-2 text-sm">
        <Button
          variant="outline"
          size="sm"
          disabled={offset === 0}
          onClick={() => setOffset(Math.max(0, offset - 25))}
        >
          {localize('com_ui_previous')}
        </Button>
        <span className="text-text-secondary">
          {offset + 1}–{offset + rows.length}
          {tasks.data?.page.total ? ` / ${tasks.data.page.total}` : ''}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={!tasks.data?.page.hasMore}
          onClick={() => setOffset(offset + 25)}
        >
          {localize('com_ui_next')}
        </Button>
      </div>
    </>
  );
}

function WorkOrderResults({
  userId,
  groupId,
  query,
  onChoose,
  pendingReferences,
  onTogglePending,
  onPreview,
  page,
  onPageChange,
  onSnapshotChanged,
  showEmpty = false,
}: {
  userId: string;
  groupId?: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
  pendingReferences: SelectedReference[];
  onTogglePending: (reference: SelectedReference) => void;
  onPreview: (reference: SelectedReference) => void;
  page: OrderPage;
  onPageChange: (page: OrderPage) => void;
  onSnapshotChanged: (groupId: string) => void;
  showEmpty?: boolean;
}) {
  const localize = useLocalize();
  const scope = JSON.stringify([
    userId,
    captureLeafSession(userId).generation,
    groupId,
    query.trim(),
  ]);
  const offset = page.scope === scope ? page.offset : 0;
  const snapshotToken = page.scope === scope ? page.snapshotToken : undefined;
  const results = useWorkOrderSearch(userId, groupId, query.trim(), offset, snapshotToken, 'all');
  const changed =
    isAxiosError(results.error) &&
    results.error.response?.status === 409 &&
    results.error.response.data?.error_code === 'WORK_ORDER_SEARCH_SNAPSHOT_CHANGED';
  useLayoutEffect(() => {
    if (changed && groupId) onSnapshotChanged(groupId);
  }, [changed, groupId, onSnapshotChanged]);
  if (!groupId) return null;
  if (!userId || !isLeafSessionCurrent(captureLeafSession(userId))) {
    return (
      <p role="alert" className="p-4 text-sm">
        {localize('com_ui_leaf_search_failed')}
      </p>
    );
  }
  if (results.isLoading)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (results.error) {
    return (
      <div role="alert" className="space-y-2 p-4 text-sm">
        <p>
          {localize(
            changed ? 'com_ui_leaf_work_order_search_changed' : 'com_ui_leaf_search_failed',
          )}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (changed) {
              onPageChange({ scope, offset: 0 });
            } else {
              void results.refetch();
            }
          }}
        >
          {localize(changed ? 'com_ui_leaf_work_order_search_restart' : 'com_ui_retry')}
        </Button>
      </div>
    );
  }
  const rows = results.data?.orders ?? [];
  if (!rows.length) {
    if (!showEmpty && results.data?.sourceCompleteness === 'complete') return null;
    return (
      <div role="status" className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_no_results')}
        {results.data?.sourceCompleteness !== 'complete' && (
          <p>{localize('com_ui_leaf_work_order_search_incomplete')}</p>
        )}
      </div>
    );
  }
  return (
    <>
      <p className="text-text-secondary px-3 py-2 text-xs">
        {localize('com_ui_leaf_work_order_search_scope')}
        {results.data?.sourceCompleteness !== 'complete' &&
          ` ${localize('com_ui_leaf_work_order_search_incomplete')}`}
      </p>
      <ul className="divide-y">
        {rows.map((order) => {
          const reference: SelectedReference = {
            kind: 'work_order',
            scope: 'authorized_group_system_captures',
            groupId: order.groupId,
            id: order.id,
            sourceId: `system:work_order:${order.id}`,
            label: order.title,
          };
          return (
            <li key={order.id}>
              <SearchResultRow
                reference={reference}
                pendingReferences={pendingReferences}
                onChoose={onChoose}
                onTogglePending={onTogglePending}
                onPreview={onPreview}
              >
                <span className="block font-medium">{order.title}</span>
                <span className="text-text-secondary block text-xs">
                  #{order.id} · {order.status}
                </span>
              </SearchResultRow>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between border-t p-2 text-sm">
        <Button
          variant="outline"
          size="sm"
          disabled={offset === 0}
          onClick={() => onPageChange({ scope, offset: Math.max(0, offset - 25), snapshotToken })}
        >
          {localize('com_ui_previous')}
        </Button>
        <span>
          {offset + 1}–{offset + rows.length}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={!results.data?.page.hasMore}
          onClick={() => {
            if (results.data) {
              onPageChange({
                scope,
                offset: offset + 25,
                snapshotToken: results.data.page.snapshotToken,
              });
            }
          }}
        >
          {localize('com_ui_next')}
        </Button>
      </div>
    </>
  );
}

function WhatsAppResults({
  userId,
  query,
  onChoose,
  pendingReferences,
  onTogglePending,
  onPreview,
  showEmpty = false,
}: {
  userId: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
  pendingReferences: SelectedReference[];
  onTogglePending: (reference: SelectedReference) => void;
  onPreview: (reference: SelectedReference) => void;
  showEmpty?: boolean;
}) {
  const localize = useLocalize();
  const accounts = useWhatsAppAccounts(userId);
  // The accounts endpoint only returns lines the current user is authorized to read.
  const searchableAccounts =
    accounts.data?.accounts.filter(
      (account) => account.kind === 'personal' || account.kind === 'company',
    ) ?? [];
  const [accountFilter, setAccountFilter] = useState('all');
  const selectedAccountId = searchableAccounts.some((account) => account.id === accountFilter)
    ? accountFilter
    : 'all';
  const selectedAccounts = searchableAccounts.filter(
    (account) => selectedAccountId === 'all' || account.id === selectedAccountId,
  );
  if (accounts.isLoading)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')}
      </p>
    );
  if (accounts.error)
    return (
      <p role="alert" className="p-4 text-sm">
        {localize('com_ui_leaf_search_failed')}
      </p>
    );
  if (searchableAccounts.length === 0)
    return showEmpty ? (
      <p role="status" className="text-text-secondary p-4 text-sm">
        {localize('com_ui_leaf_search_no_results')}
      </p>
    ) : null;
  return (
    <>
      {searchableAccounts.length > 1 && (
        <label className="text-text-secondary flex items-center gap-2 p-2 text-sm">
          <span>{localize('com_ui_leaf_search_account')}</span>
          <select
            className="border-border-medium text-text-primary min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1"
            value={selectedAccountId}
            onChange={(event) => setAccountFilter(event.target.value)}
          >
            <option value="all">{localize('com_ui_leaf_search_all_accounts')}</option>
            {searchableAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {selectedAccounts.map((account) => (
        <WhatsAppAccountSearchResults
          key={account.id}
          userId={userId}
          accountId={account.id}
          accountKind={account.kind}
          accountLabel={account.label}
          query={query}
          onChoose={onChoose}
          pendingReferences={pendingReferences}
          onTogglePending={onTogglePending}
          onPreview={onPreview}
          showEmpty={showEmpty}
        />
      ))}
    </>
  );
}

type WhatsAppAccountSearchResultsProps = {
  userId: string;
  accountId: string;
  accountKind: 'personal' | 'company';
  accountLabel: string;
  query: string;
  onChoose: (reference: SelectedReference) => void;
  pendingReferences: SelectedReference[];
  onTogglePending: (reference: SelectedReference) => void;
  onPreview: (reference: SelectedReference) => void;
  showEmpty: boolean;
};

type WhatsAppAccountSearchProps = Omit<WhatsAppAccountSearchResultsProps, 'accountKind'>;

function WhatsAppAccountSearchResults({
  userId,
  accountId,
  accountKind,
  accountLabel,
  query,
  onChoose,
  pendingReferences,
  onTogglePending,
  onPreview,
  showEmpty,
}: WhatsAppAccountSearchResultsProps) {
  if (accountKind === 'company') {
    return (
      <CompanyWhatsAppAccountSearchResults
        userId={userId}
        accountId={accountId}
        accountLabel={accountLabel}
        query={query}
        onChoose={onChoose}
        pendingReferences={pendingReferences}
        onTogglePending={onTogglePending}
        onPreview={onPreview}
        showEmpty={showEmpty}
      />
    );
  }
  return (
    <PersonalWhatsAppAccountSearchResults
      userId={userId}
      accountId={accountId}
      accountLabel={accountLabel}
      query={query}
      onChoose={onChoose}
      pendingReferences={pendingReferences}
      onTogglePending={onTogglePending}
      onPreview={onPreview}
      showEmpty={showEmpty}
    />
  );
}

type WhatsAppSearchRow = { id: string; title?: string };

function PersonalWhatsAppAccountSearchResults({
  userId,
  accountId,
  accountLabel,
  query,
  onChoose,
  pendingReferences,
  onTogglePending,
  onPreview,
  showEmpty,
}: WhatsAppAccountSearchProps) {
  const chats = useWhatsAppChats(userId, accountId, false, query.trim());
  const contacts = useWhatsAppContacts(userId, accountId, query.trim());
  const chatRows = chats.data?.pages.flatMap((page) => page.items) ?? [];
  const contactRows = contacts.data?.pages.flatMap((page) => page.items) ?? [];
  const rows = mergeWhatsAppSearchRows(
    chatRows,
    contactRows.map((contact) => ({
      id: contact.id,
      title: contact.displayName ?? contact.phone,
    })),
  );
  return (
    <WhatsAppSearchResultsList
      accountId={accountId}
      accountLabel={accountLabel}
      rows={rows}
      loading={
        chats.isSearchPending || chats.isLoading || contacts.isSearchPending || contacts.isLoading
      }
      error={!!chats.error || !!contacts.error}
      onRetry={() => {
        if (chats.error) void chats.refetch();
        if (contacts.error) void contacts.refetch();
      }}
      hasNextPage={!!chats.hasNextPage || !!contacts.hasNextPage}
      fetchNextPage={() => {
        if (chats.hasNextPage) void chats.fetchNextPage();
        if (contacts.hasNextPage) void contacts.fetchNextPage();
      }}
      isFetchingNextPage={chats.isFetchingNextPage || contacts.isFetchingNextPage}
      onChoose={onChoose}
      pendingReferences={pendingReferences}
      onTogglePending={onTogglePending}
      onPreview={onPreview}
      showEmpty={showEmpty}
    />
  );
}

function CompanyWhatsAppAccountSearchResults({
  userId,
  accountId,
  accountLabel,
  query,
  onChoose,
  pendingReferences,
  onTogglePending,
  onPreview,
  showEmpty,
}: WhatsAppAccountSearchProps) {
  const chats = useWhatsAppChats(userId, accountId, false, query.trim());
  const contacts = useWhatsAppCompanyContacts(userId, accountId, query.trim());
  const chatRows = chats.data?.pages.flatMap((page) => page.items) ?? [];
  const contactRows = contacts.data?.pages.flatMap((page) => page.items) ?? [];
  const rows = mergeWhatsAppSearchRows(
    chatRows,
    contactRows.map((contact) => ({
      id: contact.chatId,
      // In a group the observed name belongs to a member, not the conversation.
      title: contact.chatId.endsWith('@g.us')
        ? contact.chatTitle?.trim()
        : contact.observedName?.trim() || searchableContactId(contact),
    })),
  );
  return (
    <WhatsAppSearchResultsList
      accountId={accountId}
      accountLabel={accountLabel}
      rows={rows}
      loading={
        chats.isSearchPending || chats.isLoading || contacts.isSearchPending || contacts.isLoading
      }
      error={!!chats.error || !!contacts.error}
      onRetry={() => {
        if (chats.error) void chats.refetch();
        if (contacts.error) void contacts.refetch();
      }}
      hasNextPage={!!chats.hasNextPage || !!contacts.hasNextPage}
      fetchNextPage={() => {
        if (chats.hasNextPage) void chats.fetchNextPage();
        if (contacts.hasNextPage) void contacts.fetchNextPage();
      }}
      isFetchingNextPage={chats.isFetchingNextPage || contacts.isFetchingNextPage}
      onChoose={onChoose}
      pendingReferences={pendingReferences}
      onTogglePending={onTogglePending}
      onPreview={onPreview}
      showEmpty={showEmpty}
    />
  );
}

function mergeWhatsAppSearchRows(
  chats: WhatsAppSearchRow[],
  contacts: WhatsAppSearchRow[],
): WhatsAppSearchRow[] {
  const rows = new Map<string, WhatsAppSearchRow>();
  for (const chat of chats) rows.set(chat.id, chat);
  for (const contact of contacts) {
    if (!rows.has(contact.id) || contact.title) rows.set(contact.id, contact);
  }
  return [...rows.values()];
}

function searchableContactId(contact: WhatsAppCompanyContact): string | undefined {
  const candidate = contact.contactId.split('@', 1)[0];
  return /^\+?\d{5,20}$/.test(candidate) ? candidate : undefined;
}

function WhatsAppSearchResultsList({
  accountId,
  accountLabel,
  rows,
  loading,
  error,
  onRetry,
  hasNextPage,
  fetchNextPage,
  isFetchingNextPage,
  onChoose,
  pendingReferences,
  onTogglePending,
  onPreview,
  showEmpty,
}: {
  accountId: string;
  accountLabel: string;
  rows: WhatsAppSearchRow[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  hasNextPage: boolean;
  fetchNextPage: () => void;
  isFetchingNextPage: boolean;
  onChoose: (reference: SelectedReference) => void;
  pendingReferences: SelectedReference[];
  onTogglePending: (reference: SelectedReference) => void;
  onPreview: (reference: SelectedReference) => void;
  showEmpty: boolean;
}) {
  const localize = useLocalize();
  if (loading && rows.length === 0)
    return (
      <p role="status" className="p-4 text-sm">
        {localize('com_ui_loading')} · {accountLabel}
      </p>
    );
  return (
    <>
      {error && (
        <div className="space-y-2 p-3" role="alert">
          <p className="text-text-secondary text-sm">
            {localize('com_ui_leaf_search_failed')} · {accountLabel}
          </p>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {rows.length > 0 && (
        <ul className="divide-y">
          {rows.map((chat) => {
            const isGroup = chat.id.endsWith('@g.us');
            const source = localize('com_ui_leaf_search_whatsapp');
            const category = isGroup ? `${source} · ${localize('com_ui_group')}` : source;
            const displayName = displayReferenceName(chat.title?.trim() ?? '') || category;
            const reference: SelectedReference = {
              kind: 'whatsapp_chat',
              accountId,
              chatId: chat.id,
              label: displayName,
            };
            return (
              <li key={chat.id}>
                <SearchResultRow
                  reference={reference}
                  pendingReferences={pendingReferences}
                  onChoose={onChoose}
                  onTogglePending={onTogglePending}
                  onPreview={onPreview}
                >
                  <span className="block font-medium">{displayName}</span>
                  {displayName !== category && (
                    <span className="text-text-secondary block text-xs">{category}</span>
                  )}
                </SearchResultRow>
              </li>
            );
          })}
        </ul>
      )}
      {rows.length === 0 && showEmpty && !error && (
        <p role="status" className="text-text-secondary p-4 text-sm">
          {localize('com_ui_leaf_search_no_results')}
        </p>
      )}
      {hasNextPage && (
        <div className="border-t p-2 text-right">
          <Button variant="outline" size="sm" disabled={isFetchingNextPage} onClick={fetchNextPage}>
            {localize('com_ui_load_more')}
          </Button>
        </div>
      )}
    </>
  );
}
