import { useCallback, useEffect, useState, useMemo, memo, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { useRecoilValue } from 'recoil';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { buttonVariants } from '@librechat/client';
import { Plus } from 'lucide-react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type { InfiniteQueryObserverResult } from '@tanstack/react-query';
import type { ConversationListResponse } from 'librechat-data-provider';
import type { List } from 'react-virtualized';
import {
  useProjectsInfiniteQuery,
  useConversationsInfiniteQuery,
  usePinnedConversationsQuery,
  useTitleGeneration,
} from '~/data-provider';
import {
  chatFilterTagsAtom,
  chatSortAtom,
  isArchivedChatViewAtom,
  showProjectChatsAtom,
} from '~/components/Conversations/chatFilters';
import {
  resolveAssistantScopeTarget,
  selectedSpecialAgent,
} from '~/data-provider/Leaf/assistantScope';
import {
  useLocalize,
  useAuthContext,
  useLocalStorage,
  useNavScrolling,
  useScrollFade,
} from '~/hooks';
import { chatFacetParamsAtom, useFreshLocalDay } from '~/components/Conversations/facets';
import AgentMarketplaceButton from '~/components/Nav/AgentMarketplaceButton';
import { masterConversationKey } from '~/data-provider/Leaf/masterBootstrap';
import PrimaryAssistant from '~/components/UnifiedSidebar/PrimaryAssistant';
import ProjectsSection from '~/components/Conversations/ProjectsSection';
import { useOptionalLeafLifecycle } from '~/data-provider/Leaf/provider';
import ChatFilterMenu from '~/components/Conversations/ChatFilterMenu';
import { openSocialRoomCreateDialog } from '~/components/Social/events';
import SidebarGroupSwitch from '~/components/Leaf/SidebarGroupSwitch';
import PinnedSection from '~/components/Conversations/PinnedSection';
import useSpecialAgent from '~/data-provider/Leaf/useSpecialAgent';
import ProjectNamesProvider from '~/Providers/ProjectNamesContext';
import useDrawerViewport from '~/hooks/Nav/useDrawerViewport';
import useSidebarToggle from '~/hooks/Nav/useSidebarToggle';
import { Conversations } from '~/components/Conversations';
import { cn, collectPinnedConversations } from '~/utils';
import SearchBar from '~/components/Nav/SearchBar';
import store from '~/store';

const ConversationsSection = memo(() => {
  const localize = useLocalize();
  const isSmallScreen = useDrawerViewport();
  const { setSidebarOpen } = useSidebarToggle();
  const { isAuthenticated, user } = useAuthContext();
  const chatsHeaderTrailing = (
    <>
      {user?.provider === 'leaf' ? (
        <button
          type="button"
          aria-label={localize('com_social_rooms_new_chat')}
          title={localize('com_social_rooms_new_chat')}
          className={cn(buttonVariants({ variant: 'section-action', size: 'icon-xs' }), 'shrink-0')}
          onClick={openSocialRoomCreateDialog}
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>
      ) : null}
      <ChatFilterMenu />
    </>
  );
  const { conversationId } = useParams();
  const currentConversation = useQuery(
    [QueryKeys.conversation, conversationId],
    () => dataService.getConversationById(conversationId!),
    {
      enabled: user?.provider === 'leaf' && !!conversationId && conversationId !== 'new',
      staleTime: 30000,
    },
  );
  const openSpecialAgent = useSpecialAgent();
  const lifecycle = useOptionalLeafLifecycle();
  const leafGroupId = lifecycle?.context.data?.room?.groupIds;
  const scopeReady = !lifecycle || !!leafGroupId?.length;
  const masterRoom = lifecycle?.context.data?.room;
  const masterScope =
    masterRoom && masterRoom.state === 'READY'
      ? { type: masterRoom.type, groupIds: masterRoom.groupIds }
      : undefined;
  const masterIdQuery = useQuery(
    lifecycle && masterScope
      ? masterConversationKey(lifecycle.accountId, masterScope)
      : ['leafMasterDisabled'],
    () => dataService.resolveLeafMasterConversation(masterScope!),
    { enabled: !!lifecycle && !!masterScope && isAuthenticated, staleTime: 30000, retry: false },
  );
  const masterId = masterIdQuery.data?.conversationId;
  const masterEntryRef = useRef<{ open: () => void }>(null);
  useTitleGeneration(isAuthenticated);

  const [isChatsExpanded, setIsChatsExpanded] = useLocalStorage('chatsExpanded', true);

  const tags = useAtomValue(chatFilterTagsAtom);
  const sort = useAtomValue(chatSortAtom);
  const isArchivedView = useAtomValue(isArchivedChatViewAtom);
  const showProjectChats = useAtomValue(showProjectChatsAtom);
  /** Date, endpoint and attachment facets, already shaped as list parameters. */
  const facetParams = useAtomValue(chatFacetParamsAtom);
  /** Keeps the date facets' midnight anchor advancing while the list is mounted. */
  useFreshLocalDay();
  const search = useRecoilValue(store.search);
  /** The same projects ProjectsSection reads, so an empty Chats list can tell "every
   *  chat lives under a project" from "this account has nothing yet". Shared key, so
   *  this costs no second request. */
  const {
    data: projectsData,
    isSuccess: projectsLoaded,
    isError: projectsFailed,
  } = useProjectsInfiniteQuery(
    { sortBy: 'lastConversationAt', sortDirection: 'desc', limit: 25 },
    { enabled: isAuthenticated, staleTime: 30000, cacheTime: 300000 },
  );
  /** Only a loaded, empty project list proves the account has nothing yet. While the
   *  projects are loading or failed to load, an empty Chats list claims no more than
   *  that nothing sits outside a project. */
  const hasProjects = !projectsLoaded || (projectsData?.pages[0]?.projects?.length ?? 0) > 0;
  /** By default each project chat shows only under its project. Turning the preference on
   *  lists it under Chats too, badged with its folder, for users who look for recent work
   *  there first. Search and the archived view stay whole either way: both are places the user
   *  goes to find something, and a project chat that appears in neither list nor result
   *  would have no way back. So does a list whose projects failed to load, which would
   *  otherwise hide every project chat behind a section that cannot show them. */
  const scopeToUnassigned =
    !showProjectChats &&
    !isArchivedView &&
    !search.debouncedQuery &&
    !(projectsFailed && projectsData == null);

  const {
    data,
    fetchNextPage,
    isFetchingNextPage,
    isLoading,
    isFetching,
    isPreviousData,
    isError,
    refetch,
  } = useConversationsInfiniteQuery(
    {
      /** Omitted rather than `false`: the parameter's absence is what the server reads
       *  as "not archived", and a stray `isArchived=false` would key a third cache. */
      isArchived: isArchivedView ? true : undefined,
      sortBy: sort.field,
      sortDirection: sort.direction,
      tags: tags.length === 0 ? undefined : tags,
      search: search.debouncedQuery || undefined,
      projectId: scopeToUnassigned ? 'unassigned' : undefined,
      leafGroupId,
      ...facetParams,
    },
    {
      enabled: isAuthenticated && scopeReady,
      retry: user?.provider === 'leaf' ? false : undefined,
      keepPreviousData: false,
      staleTime: 30000,
      cacheTime: 300000,
    },
  );

  const computedHasNextPage = useMemo(() => {
    if (data?.pages && data.pages.length > 0) {
      const lastPage: ConversationListResponse = data.pages[data.pages.length - 1];
      return lastPage.nextCursor !== null;
    }
    return false;
  }, [data?.pages]);

  const conversationsRef = useRef<List | null>(null);

  const { moveToTop } = useNavScrolling<ConversationListResponse>({
    fetchNextPage: async (options?) => {
      if (computedHasNextPage) {
        return fetchNextPage(options);
      }
      return Promise.resolve({} as InfiniteQueryObserverResult<ConversationListResponse, unknown>);
    },
    isFetchingNext: isFetchingNextPage,
  });

  const conversations = useMemo(() => {
    return data
      ? data.pages
          .flatMap((page) => page.conversations)
          .filter((conversation) => conversation.conversationId !== masterId)
      : [];
  }, [data, masterId]);

  /** Pins are fetched on their own so one older than the first page of the chats list
   * still shows on first paint, instead of appearing only once that list scrolls to it.
   * The Chats filters are deliberately not passed: they narrow that list alone. */
  const {
    data: pinnedData,
    isSuccess: isPinnedFetched,
    isFetching: isPinnedFetching,
    dataUpdatedAt: pinnedUpdatedAt,
  } = usePinnedConversationsQuery({ enabled: isAuthenticated && scopeReady }, leafGroupId);
  const isPinnedComplete = isPinnedFetched && !isPinnedFetching;

  /* `groupConversations` strips pins from the chats groups. A failed
     refetch keeps the previous dedicated result, so merge in pins from the
     live chats cache rather than hiding a newly pinned row — but only while that
     cache holds the same unarchived chats this section shows. */
  const pinnedConversations = useMemo(
    () =>
      collectPinnedConversations(
        pinnedData?.conversations?.filter(
          (conversation) => conversation.conversationId !== masterId,
        ),
        isArchivedView ? [] : conversations,
      ),
    [pinnedData?.conversations, conversations, isArchivedView, masterId],
  );

  /**
   * Selecting a conversation is the most common close path — it must take
   * the animated route or the drawer stalls on the new conversation's
   * commit before it starts sliding. `afterSlide` carries that navigation:
   * run synchronously it would flush the conversation switch in the tap's
   * task and stall the slide anyway; deferred, it lands mid-slide. Desktop
   * runs it immediately (nothing slides).
   */
  const toggleNav = useCallback(
    (afterSlide?: () => void) => {
      if (isSmallScreen) {
        setSidebarOpen(false, afterSlide);
        return;
      }
      afterSlide?.();
    },
    [isSmallScreen, setSidebarOpen],
  );

  const loadMoreConversations = useCallback(() => {
    if (isFetchingNextPage || !computedHasNextPage) {
      return;
    }
    fetchNextPage();
  }, [isFetchingNextPage, computedHasNextPage, fetchNextPage]);

  const retryConversations = useCallback(() => {
    void refetch();
  }, [refetch]);

  const isSearchLoading =
    search.isTyping ||
    (!!search.query && (isLoading || (isFetching && conversations.length === 0)));

  /** Projects, Pinned and Chats share one scroll container so the sidebar scrolls
   *  as a single surface: the chats list is virtualized against this viewport
   *  rather than scrolling inside a pane of its own. */
  const [scrollViewport, setScrollViewport] = useState<HTMLDivElement | null>(null);
  const { attach: attachScrollFade, hasMore: hasMoreBelow } = useScrollFade<HTMLDivElement>();
  /** The viewport is both the element sections measure against and the one that
   *  scrolls, so the fade and the state setter share one callback ref. */
  const setScrollViewportNode = useCallback(
    (node: HTMLDivElement | null) => {
      setScrollViewport(node);
      attachScrollFade(node);
    },
    [attachScrollFade],
  );
  const [scrollContent, setScrollContent] = useState<HTMLDivElement | null>(null);

  /** Searching replaces what the surface holds: Projects and Pinned leave and
   *  the chats become results. A scroll position kept from the previous
   *  contents would open those results partway down whenever they are long
   *  enough for the browser not to clamp it, so the surface returns to the top
   *  whenever it changes what it is showing. */
  const isSearching = Boolean(search.query);
  useEffect(() => {
    if (scrollViewport) {
      scrollViewport.scrollTop = 0;
    }
  }, [isSearching, scrollViewport]);

  return (
    <ProjectNamesProvider data={projectsData} isPending={!projectsLoaded && !projectsFailed}>
      <div
        className="flex h-full min-h-0 flex-col overflow-hidden pt-2 pb-3"
        role="region"
        aria-label={localize('com_ui_chat_history')}
      >
        <SidebarGroupSwitch
          onRoomSelected={() => {
            const route = window.location.href;
            const open = async () => {
              const agentId = await resolveAssistantScopeTarget(
                conversationId,
                masterId,
                currentConversation.data,
                async () => {
                  const result = await currentConversation.refetch();
                  if (result.isError)
                    throw new Error('ASSISTANT_CONVERSATION_IDENTITY_UNAVAILABLE');
                  return result.data;
                },
              );
              if (window.location.href !== route) return;
              if (agentId) await openSpecialAgent(agentId);
              else masterEntryRef.current?.open();
            };
            void open().catch(() => window.dispatchEvent(new Event('leaf:master-claim-failed')));
          }}
        />
        <div className="flex items-center pr-3">
          <div className="min-w-0 flex-1">
            <PrimaryAssistant
              ref={masterEntryRef}
              onNavigate={toggleNav}
              masterId={masterId}
              masterAgentId={lifecycle?.context.data?.masterAgentId}
            />
          </div>
          <AgentMarketplaceButton onNavigate={toggleNav} />
        </div>
        {/* The search field owns this row alone; filtering and ordering moved beside the
          Chats heading, where the list they act on is labelled. On mobile the field
          itself lives in the drawer's bottom bar, within thumb reach. */}
        {!isSmallScreen && search.enabled && (
          <div className="flex items-center px-3">
            <SearchBar isSmallScreen={isSmallScreen} />
          </div>
        )}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={setScrollViewportNode}
            className="min-h-0 flex-1 scrollbar-gutter-stable overflow-x-hidden overflow-y-auto"
          >
            {/* `min-h-full` keeps the sections filling a tall sidebar, so the chats
            list still claims the space below them when there is little to show. */}
            <div ref={setScrollContent} className="flex min-h-full flex-col">
              {!search.query && (
                <PinnedSection
                  activeAgentId={selectedSpecialAgent(
                    conversationId,
                    currentConversation.data,
                    lifecycle?.context.data?.masterAgentId,
                    masterId,
                  )}
                  conversations={pinnedConversations}
                  toggleNav={toggleNav}
                  isSmallScreen={isSmallScreen}
                  /* Only a successful drain proves the list is whole: a failed later
                 page still publishes partial data and stops fetching. The Chats filters
                 never reach this query, so nothing else can truncate it. */
                  membershipComplete={isPinnedComplete}
                  /* When that drain last ran, which decides whether it is current
                 enough to prune the stored order against. */
                  membershipUpdatedAt={pinnedUpdatedAt}
                />
              )}
              {!search.query && (
                <ProjectsSection toggleNav={toggleNav} isAuthenticated={isAuthenticated} />
              )}
              {scopeReady ? (
                <Conversations
                  conversations={conversations}
                  excludedConversationId={masterId}
                  moveToTop={moveToTop}
                  toggleNav={toggleNav}
                  containerRef={conversationsRef}
                  loadMoreConversations={loadMoreConversations}
                  isLoading={isFetchingNextPage || isLoading}
                  isSearchLoading={isSearchLoading || isPreviousData}
                  isChatsExpanded={isChatsExpanded}
                  setIsChatsExpanded={setIsChatsExpanded}
                  hasNextPage={computedHasNextPage}
                  isError={isError}
                  onRetry={retryConversations}
                  chatsHeaderTrailing={chatsHeaderTrailing}
                  accountHasProjects={scopeToUnassigned && hasProjects}
                  scrollViewport={scrollViewport}
                  scrollContent={scrollContent}
                />
              ) : (
                <p role="status" className="text-text-secondary px-3 py-3 text-sm">
                  {localize('com_ui_leaf_choose_workspace_for_chats')}
                </p>
              )}
            </div>
          </div>
          {/* The last row fades rather than being cut off, so a list that continues
          below the fold says so without a scrollbar having to appear. */}
          <div
            aria-hidden="true"
            className={cn(
              'from-surface-sidebar pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t to-transparent transition-opacity duration-200 motion-reduce:transition-none',
              hasMoreBelow ? 'opacity-100' : 'opacity-0',
            )}
          />
        </div>
      </div>
    </ProjectNamesProvider>
  );
});

ConversationsSection.displayName = 'ConversationsSection';

export default ConversationsSection;
