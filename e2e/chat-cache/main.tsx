import { Component, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'jotai';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import type { TMessage } from 'librechat-data-provider';
import { QueryKeys, nextLatest } from './transport';
import { retainMessages } from '../../client/src/data-provider/Messages/retention';
import {
  fetchRecentConversationMessages,
  useOlderMessages,
} from '../../client/src/data-provider/Messages/queries';
import MessagesView from '../../client/src/components/Chat/Messages/MessagesView';
import { Host } from './host';
import { coverage } from './coverage.mjs';
import './style.css';

class FixtureErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('Chat cache fixture render failed', error);
  }

  render() {
    if (this.state.error)
      return (
        <pre role="alert" data-testid="fixture-render-error">
          {this.state.error.stack ?? this.state.error.message}
        </pre>
      );
    return this.props.children;
  }
}

const client = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
    mutations: { retry: false },
  },
});
const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
function Room({
  room,
  onStatus,
  busy,
  onBusy,
}: {
  room: string;
  onStatus: (value: object) => void;
  busy: boolean;
  onBusy: (value: boolean) => void;
}) {
  const [streaming, setStreaming] = useState(false);
  const query = useQuery<TMessage[]>([QueryKeys.messages, room], () =>
    fetchRecentConversationMessages(room, client),
  );
  const rows = query.data ?? [];
  const older = useOlderMessages(room, { isStreaming: streaming });
  const latest = useRef(older);
  latest.current = older;
  const active = useRef(true);
  useEffect(
    () => () => {
      active.current = false;
    },
    [],
  );
  const [traversals, setTraversals] = useState<object[]>([]);
  const report = (phase: string) => {
    const cached = client.getQueryCache().findAll([QueryKeys.messages]);
    const bodies = cached.map((q) => ({
      room: q.queryKey[1],
      count: Array.isArray(q.state.data) ? q.state.data.length : 0,
      observers: q.getObserversCount(),
    }));
    const element = document.querySelector<HTMLElement>('[data-message-scroll-anchor]');
    onStatus({
      phase,
      bodies,
      totalBodies: bodies.reduce((sum, b) => sum + b.count, 0),
      toolParts: client.getQueryCache().findAll([QueryKeys.toolCallPart]).length,
      mutations: client.getMutationCache().getAll().length,
      mounted: document
        .querySelector('[data-testid="virtualized-message-list"]')
        ?.getAttribute('data-rendered-rows'),
      totalRows: client.getQueryData<TMessage[]>([QueryKeys.messages, room])?.length,
      firstId: client.getQueryData<TMessage[]>([QueryKeys.messages, room])?.[0]?.messageId,
      lastId: client.getQueryData<TMessage[]>([QueryKeys.messages, room])?.at(-1)?.messageId,
      gap: element ? element.scrollHeight - element.clientHeight - element.scrollTop : null,
    });
  };
  const stressHistoryWindow = async () => {
    onBusy(true);
    const started = Date.now();
    const run = coverage(room);
    const maxPages = 8;
    let pages = 0;
    const inspect = () => {
      if (!active.current) throw new Error('Traversal room unmounted');
      const list = document.querySelector<HTMLElement>('[data-testid="virtualized-message-list"]');
      if (!list?.querySelector('[data-row]'))
        throw new Error('Production virtualized rows are not mounted');
      const renderedRowsAttribute = list.getAttribute('data-rendered-rows');
      const renderedRows = Number(renderedRowsAttribute);
      const actualRows = list.querySelectorAll('[data-row]').length;
      if (
        renderedRowsAttribute === null ||
        !Number.isSafeInteger(renderedRows) ||
        renderedRows <= 0 ||
        actualRows !== renderedRows ||
        renderedRows > 40
      )
        throw new Error(
          `Virtualized row count is invalid or unbounded: attribute=${renderedRowsAttribute}, actual=${actualRows}`,
        );
      return (client.getQueryData<TMessage[]>([QueryKeys.messages, room]) ?? []).map(
        (m) => m.messageId,
      );
    };
    try {
      run.observe(inspect(), true);
      while (latest.current.hasOlder && pages < maxPages) {
        if (Date.now() - started > 30000) throw new Error('History-window test deadline exceeded');
        const before = latest.current.completedOlderRequest;
        if (!latest.current.loadOlder())
          throw new Error('Synthetic traversal could not start page');
        const deadline = Date.now() + 5000;
        do {
          await frame();
        } while (latest.current.completedOlderRequest === before && Date.now() < deadline);
        if (latest.current.completedOlderRequest === before || latest.current.loadOlderError)
          throw new Error('Synthetic page failed or timed out');
        const ids = inspect();
        run.observe(ids);
        if (ids.length > 120) throw new Error('Message body cache exceeded 120');
        pages++;
        await frame();
      }
      await pause(1050);
      if (pages !== maxPages) throw new Error('History-window test stopped before its page budget');
      if (Date.now() - started > 30000) throw new Error('History-window test deadline exceeded');
      const retainedBodies = inspect().length;
      if (retainedBodies !== 120)
        throw new Error(`History window did not reach the 120-body limit: ${retainedBodies}`);
      setTraversals((previous) => [
        ...previous,
        {
          room,
          olderPages: pages,
          retainedBodies,
          started,
          elapsedMs: Date.now() - started,
          virtualized: true,
          fullCoverage: false,
        },
      ]);
      report('history window complete');
    } catch (error) {
      setTraversals((previous) => [
        ...previous,
        {
          room,
          started,
          completed: false,
          failure: error instanceof Error ? error.message : 'Non-Error fixture failure',
        },
      ]);
    } finally {
      onBusy(false);
    }
  };
  const stream = async () => {
    setStreaming(true);
    for (let i = 0; i < 45; i++) {
      client.setQueryData<TMessage[]>([QueryKeys.messages, room], (messages) => {
        if (!messages?.length) throw new Error('No messages to stream into');
        const tail = messages.at(-1)!;
        return [
          ...messages.slice(0, -1),
          { ...tail, text: `${tail.text}\nSynthetic streaming delta ${i}` },
        ];
      });
      await pause(35);
    }
    setStreaming(false);
    report('stream complete');
  };
  const image = () => {
    client.setQueryData<TMessage[]>([QueryKeys.messages, room], (messages) =>
      messages?.map((m, i) => (i === messages.length - 1 ? { ...m, text: `image:${m.text}` } : m)),
    );
  };
  const tool = () => {
    const id = rows[0]?.messageId;
    if (id)
      client.setQueryData([QueryKeys.toolCallPart, room, id, 'fixture-part'], {
        output: Array.from({ length: 10000 }, (_, n) => `Tool ${n}`).join('\n'),
      });
    report('tool part cached');
  };
  return (
    <Host.Provider value={{ room, messages: rows, streaming, busy }}>
      <div className="status">
        <button disabled={busy || query.isLoading} onClick={() => void stressHistoryWindow()}>
          Stress history window
        </button>
        <button disabled={busy} onClick={() => void stream()}>
          Stream
        </button>
        <button disabled={busy} onClick={image}>
          Delayed image
        </button>
        <button disabled={busy} onClick={tool}>
          Cache tool part
        </button>
        <button
          disabled={busy}
          onClick={() => {
            nextLatest.failure = true;
          }}
        >
          Fail next latest
        </button>
        <button
          disabled={busy}
          onClick={() => {
            nextLatest.delay = true;
          }}
        >
          Delay next latest
        </button>
        <button onClick={() => report('sample')}>Sample cache</button>
        <output aria-label="Traversal results">{JSON.stringify(traversals)}</output>
        <output aria-label="Request state">
          {JSON.stringify({
            room,
            older: older.isLoadingOlder,
            newer: older.isLoadingNewer,
            latest: older.isLoadingLatest,
            latestError: older.loadLatestError,
            acceptedLatest: older.acceptedLatestRequest,
          })}
        </output>
        {query.isError && <span className="error">Fixture read failed</span>}
      </div>
      <div className="viewport">
        <MessagesView
          key={room}
          messagesTree={rows}
          messages={rows}
          olderMessages={older}
          initialMessagesReady={!query.isLoading && !query.isFetching && !query.isError}
        />
      </div>
    </Host.Provider>
  );
}
function App() {
  const [room, setRoom] = useState('fixture-a');
  const [sidebar, setSidebar] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<object>({ phase: 'loading' });
  const active = useRef(room);
  active.current = room;
  useEffect(() => retainMessages(client, { isPinned: (id) => id === active.current }), []);
  return (
    <main>
      <header>
        <strong>
          Chat cache QA — synthetic transport and row body; real positioning/paging/retention
        </strong>
        <div>
          {['fixture-a', 'fixture-b', 'fixture-c'].map((id) => (
            <button key={id} disabled={busy} onClick={() => setRoom(id)}>
              {id}
            </button>
          ))}
          <button disabled={busy} onClick={() => setSidebar((value) => !value)}>
            Sidebar
          </button>
        </div>
        <output aria-label="QA measurements">{JSON.stringify(status)}</output>
      </header>
      <div className="viewport">
        {sidebar && <aside className="sidebar">Synthetic panel</aside>}
        <div className="viewport" style={{ flexDirection: 'column' }}>
          <Room key={room} room={room} onStatus={setStatus} busy={busy} onBusy={setBusy} />
          <div className="composer">Synthetic composer — no send action</div>
        </div>
      </div>
    </main>
  );
}
createRoot(document.getElementById('root')!).render(
  <Provider>
    <BrowserRouter>
      <QueryClientProvider client={client}>
        <FixtureErrorBoundary>
          <App />
        </FixtureErrorBoundary>
      </QueryClientProvider>
    </BrowserRouter>
  </Provider>,
);
