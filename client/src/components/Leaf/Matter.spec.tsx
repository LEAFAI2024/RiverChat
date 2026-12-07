import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MatterSourceEvidence } from 'librechat-data-provider';
import type { ComponentProps, ReactNode } from 'react';
import type { MatterWorkspaceProps } from './Matter';
import { formatDisplayDateTime } from '~/utils/date';
import MatterWorkspace from './Matter';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, values?: { score?: number }) =>
    values?.score ? `${key} ${values.score}/5` : key,
}));
jest.mock('@librechat/client', () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: { children: ReactNode; variant?: string; size?: string } & ComponentProps<'button'>) => (
    <button {...props}>{children}</button>
  ),
}));

describe('Matter workspace', () => {
  const selectMatter = jest.fn();
  const openEvidence = jest.fn();
  beforeEach(() => jest.clearAllMocks());
  it('renders actual timeline entries when supplied by the host', () => {
    render(
      <MatterWorkspace
        scopes={[]}
        selectedScopeId="g"
        scopeDisplay="Project A"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'g', data: [] }}
        selectedId="m1"
        detail={{
          status: 'ready',
          scopeId: 'g',
          data: {
            id: 'm1',
            title: 'Matter',
            status: 'open',
            summary: null,
            timeline: [
              {
                id: 'event1',
                type: 'matter_created',
                sequence: 1,
                occurredAt: '2026-11-25T00:00:00Z',
              },
            ],
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.getByText('com_ui_matter_created_event')).toBeInTheDocument();
    const time = screen.getByText(
      formatDisplayDateTime(new Date('2026-11-25T00:00:00Z'), {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    );
    expect(time).toHaveAttribute('datetime', '2026-11-25T00:00:00Z');
    expect(time).toHaveAttribute('title', '2026-11-25T00:00:00Z');
    expect(time).not.toHaveTextContent('2026-11-25T00:00:00Z');
  });
  it('renders recorded event semantics without exposing Intent or diagnostic scores', () => {
    render(
      <MatterWorkspace
        scopes={[]}
        selectedScopeId="g"
        scopeDisplay="Project A"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'g', data: [] }}
        selectedId="m1"
        detail={{
          status: 'ready',
          scopeId: 'g',
          data: {
            id: 'm1',
            title: 'Matter',
            status: 'open',
            summary: null,
            timeline: [
              {
                id: 'event1',
                type: 'observation_recorded',
                sequence: 1,
                occurredAt: '2026-11-27T06:52:03.000Z',
                intentSummary: 'Explore potential partnership opportunities',
                metaScore: 4,
                importanceScore: 5,
              },
            ],
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.getByText('com_ui_matter_observation_event')).toBeInTheDocument();
    expect(
      screen.queryByText('Explore potential partnership opportunities'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('com_ui_matter_event_content_unavailable')).toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_observation_meta_score 4/5')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_observation_importance 5/5')).not.toBeInTheDocument();
  });
  it('submits Matter search and sort selections to the authorized host', () => {
    const onListQueryChange = jest.fn();
    render(
      <MatterWorkspace
        scopes={[]}
        selectedScopeId="g"
        scopeDisplay="Project A"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'g', data: [] }}
        listQuery={{ searchBy: 'name', search: '', sortBy: 'date' }}
        onListQueryChange={onListQueryChange}
        selectedId={null}
        detail={null}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'com_ui_matter_search_by' }), {
      target: { value: 'number' },
    });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'M-000032' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_search' }));
    expect(onListQueryChange).toHaveBeenLastCalledWith({
      searchBy: 'number',
      search: 'M-000032',
      sortBy: 'date',
    });

    fireEvent.change(screen.getByRole('combobox', { name: 'com_ui_matter_sort_by' }), {
      target: { value: 'importance' },
    });
    expect(onListQueryChange).toHaveBeenLastCalledWith({
      searchBy: 'name',
      search: '',
      sortBy: 'importance',
    });
  });
  it('shows compact Matter rows with source dates and paginates in groups of twenty', async () => {
    const sourceOccurredAt = '2026-11-25T00:00:00Z';
    const updatedAt = '2026-12-04T09:10:00.000Z';
    const items = Array.from({ length: 25 }, (_, index) => ({
      id: `matter-${index + 1}`,
      displayNumber: `M-${String(index + 1).padStart(6, '0')}`,
      title: `Matter ${index + 1}`,
      status: 'open',
      ...(index === 0 ? { createdAt: '2026-11-20T00:00:00Z', sourceOccurredAt, updatedAt } : {}),
      importanceScore: 3,
    }));
    render(
      <MatterWorkspace
        scopes={[]}
        selectedScopeId="g"
        scopeDisplay="Project A"
        statistics={{ scopeId: 'g', total: items.length, open: items.length }}
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'g', data: items }}
        selectedId={null}
        detail={null}
        selectMatter={selectMatter}
      />,
    );

    expect(screen.getByText('Matter 1')).toBeInTheDocument();
    expect(screen.getByText('M-000001')).toBeInTheDocument();
    expect(screen.getAllByText('3/5')).toHaveLength(20);
    expect(screen.queryByText('com_ui_matter_status_open')).not.toBeInTheDocument();
    expect(
      screen.getByText(formatDisplayDateTime(new Date(sourceOccurredAt), { dateStyle: 'medium' })),
    ).toHaveAttribute('datetime', sourceOccurredAt);
    expect(
      screen.getByText(formatDisplayDateTime(new Date(updatedAt), { dateStyle: 'medium' })),
    ).toHaveAttribute('datetime', updatedAt);
    expect(screen.queryByText('Matter 21')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('2'));
    expect(await screen.findByText('Matter 21')).toBeInTheDocument();
    expect(screen.queryByText('Matter 1')).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('button').filter((button) => button.textContent?.startsWith('Matter ')),
    ).toHaveLength(5);

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_previous_page' }));
    expect(await screen.findByText('Matter 1')).toBeInTheDocument();
  });
  it('displays the active shell scope without another selector', () => {
    render(
      <MatterWorkspace
        scopes={[{ id: 'g', label: 'Project A' }]}
        selectedScopeId="g"
        scopeDisplay="Project A"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'g', data: [] }}
        selectedId={null}
        detail={null}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.queryByText('Project A')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'com_ui_matter_search_by' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'com_ui_matter_sort_by' })).toBeInTheDocument();
  });
  it('requests a host-authorized scope and displays supplied aggregate counts', () => {
    const selectScope = jest.fn();
    render(
      <MatterWorkspace
        scopes={[
          { id: 'p', label: 'Personal' },
          { id: 'g', label: 'Community' },
        ]}
        selectedScopeId="p"
        selectScope={selectScope}
        statistics={{ scopeId: 'p', total: 4, open: 2 }}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId={null}
        detail={null}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    fireEvent.change(screen.getByLabelText('com_ui_matter_scope'), { target: { value: 'g' } });
    expect(selectScope).toHaveBeenCalledWith('g');
    expect(screen.getByText('com_ui_matter_counts')).toBeInTheDocument();
  });
  it('prevents duplicate submissions and clears the form when the scope changes', async () => {
    let finish: (() => void) | undefined;
    const createMatter = jest.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const props = {
      scopes: [
        { id: 'p', label: 'Personal' },
        { id: 'g', label: 'Community' },
      ],
      selectedScopeId: 'p',
      selectScope: jest.fn(),
      list: { status: 'ready' as const, scopeId: 'p', data: [] },
      selectedId: null,
      detail: null,
      selectMatter,
      openEvidence,
      createMatter,
    };
    const { rerender } = render(<MatterWorkspace {...props} />);
    const input = screen.getByLabelText('com_ui_matter_create_title');
    fireEvent.change(input, { target: { value: 'Private title' } });
    const form = input.closest('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form!);
    fireEvent.submit(form!);
    expect(createMatter).toHaveBeenCalledTimes(1);
    rerender(<MatterWorkspace {...props} selectedScopeId="g" />);
    expect(screen.getByLabelText('com_ui_matter_create_title')).toHaveValue('');
    finish?.();
    await waitFor(() => expect(createMatter).toHaveBeenCalledTimes(1));
  });
  it('reuses the same request ID on retry after an uncertain create failure', async () => {
    const createMatter = jest
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(undefined);
    render(
      <MatterWorkspace
        scopes={[{ id: 'p', label: 'Personal' }]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId={null}
        detail={null}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
        createMatter={createMatter}
      />,
    );
    fireEvent.change(screen.getByLabelText('com_ui_matter_create_title'), {
      target: { value: 'Vendor' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_create' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('com_ui_matter_create_failed'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_create' }));
    await waitFor(() => expect(createMatter).toHaveBeenCalledTimes(2));
    expect(createMatter.mock.calls[0][2]).toBe(createMatter.mock.calls[1][2]);
    expect(createMatter.mock.calls[0][0]).toBe('p');
  });
  it('shows a failure and invokes retry instead of presenting empty data', () => {
    const retry = jest.fn();
    render(
      <MatterWorkspace
        scopes={[
          { id: 'p', label: 'Personal' },
          { id: 'g', label: 'Community' },
        ]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        statistics={{ scopeId: 'p', total: 4, open: 2 }}
        list={{ status: 'error', retry }}
        selectedId={null}
        detail={null}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_matter_list_error');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_matter_retry' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('com_ui_matter_empty')).not.toBeInTheDocument();
  });
  it('never shows stale details for another selection', () => {
    render(
      <MatterWorkspace
        scopes={[
          { id: 'p', label: 'Personal' },
          { id: 'g', label: 'Community' },
        ]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        statistics={{ scopeId: 'p', total: 4, open: 2 }}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId="b"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: {
            id: 'a',
            title: 'Private stale title',
            status: 'open',
            summary: 'Old content',
            pendingEvents: 0,
            intents: [],
            evidence: [],
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
        chat={{ scopeId: 'p', matterId: 'a', content: <p data-testid="old-chat" /> }}
      />,
    );
    expect(screen.queryByText('Private stale title')).not.toBeInTheDocument();
    expect(screen.queryByTestId('old-chat')).not.toBeInTheDocument();
  });
  it('distinguishes unavailable timeline from empty results without unrelated empty sections', () => {
    render(
      <MatterWorkspace
        scopes={[{ id: 'p', label: 'Personal' }]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId="a"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: { id: 'a', title: 'Matter', status: 'open', summary: null },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.getByText('com_ui_matter_timeline_unavailable')).toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_intents_unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_evidence_not_connected')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_no_intents')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_no_evidence')).not.toBeInTheDocument();
  });
  it('does not enable evidence without a connected handler', () => {
    render(
      <MatterWorkspace
        scopes={[]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId="a"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: {
            id: 'a',
            title: 'Matter',
            status: 'open',
            summary: null,
            timeline: [
              {
                id: 'event-e',
                type: 'observation_recorded',
                sequence: 1,
                occurredAt: '2026-12-01T00:00:00Z',
                evidence: [{ id: 'e', label: 'Document', state: 'available' }],
              },
            ],
          },
        }}
        selectMatter={selectMatter}
      />,
    );
    fireEvent.click(screen.getByText('com_ui_matter_evidence'));
    expect(screen.getByRole('button', { name: 'Document' })).toBeDisabled();
  });
  it('shows the service-assigned number in the list and full detail', () => {
    const item = { id: 'a', displayNumber: 'M-000001', title: 'Matter', status: 'open' };
    const prefetchMatter = jest.fn();
    const view = render(
      <MatterWorkspace
        scopes={[]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [item] }}
        selectedId={null}
        detail={null}
        selectMatter={selectMatter}
        prefetchMatter={prefetchMatter}
      />,
    );
    const number = screen.getByText('M-000001');
    expect(number).toBeInTheDocument();
    expect(number).toHaveClass('text-xs', 'font-normal');
    const row = screen.getByRole('button', { name: /Matter.*M-000001/ });
    expect(row).toHaveClass('font-normal');
    fireEvent.mouseEnter(row);
    expect(prefetchMatter).toHaveBeenCalledWith('a');
    view.rerender(
      <MatterWorkspace
        scopes={[]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [item] }}
        selectedId="a"
        detail={{ status: 'ready', scopeId: 'p', data: { ...item, summary: null } }}
        selectMatter={selectMatter}
      />,
    );
    expect(screen.getByRole('heading', { name: 'M-000001 Matter' })).toBeInTheDocument();
  });
  it('omits empty summary and Intent panels without fabricating content', () => {
    render(
      <MatterWorkspace
        scopes={[{ id: 'p', label: 'Personal' }]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId="a"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: {
            id: 'a',
            title: 'Matter',
            status: 'open',
            summary: null,
            manualIntent: null,
            manualSourceRef: null,
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.queryByText('com_ui_matter_manual_not_provided')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_no_summary')).not.toBeInTheDocument();
  });
  it('does not transform AI intention into factual summary or inferred evidence', () => {
    render(
      <MatterWorkspace
        scopes={[{ id: 'p', label: 'Personal' }]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId="a"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: {
            id: 'a',
            title: 'Matter',
            status: 'open',
            summary: null,
            aiIntent: 'Complete acceptance',
            aiSource: true,
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.queryByText('com_ui_matter_ai_intent')).not.toBeInTheDocument();
    expect(screen.queryByText('Complete acceptance')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_ai_source_recorded')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_manual_intent')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it('does not attach an unbound manual source to a timeline event or manufacture links', () => {
    render(
      <MatterWorkspace
        scopes={[{ id: 'p', label: 'Personal' }]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        list={{ status: 'ready', scopeId: 'p', data: [] }}
        selectedId="a"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: {
            id: 'a',
            title: 'Matter',
            status: 'open',
            summary: null,
            pendingEvents: 0,
            manualIntent: 'Check price',
            manualSourceRef: 'https://example.com/quote',
            intents: [],
            evidence: [],
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.queryByText('com_ui_matter_manual_intent')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_manual_source')).not.toBeInTheDocument();
    expect(screen.queryByText('https://example.com/quote')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
  it('hides stale data and chat when scope changes even if matter IDs match', () => {
    render(
      <MatterWorkspace
        scopes={[
          { id: 'p', label: 'Personal' },
          { id: 'g', label: 'Community' },
        ]}
        selectedScopeId="g"
        selectScope={jest.fn()}
        statistics={{ scopeId: 'p', total: 4, open: 2 }}
        list={{
          status: 'ready',
          scopeId: 'p',
          data: [{ id: 'a', title: 'Private list', status: 'open' }],
        }}
        selectedId="a"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: {
            id: 'a',
            title: 'Private detail',
            status: 'open',
            summary: 'Private summary',
            pendingEvents: 0,
            intents: [],
            evidence: [],
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
        chat={{ scopeId: 'p', matterId: 'a', content: <p data-testid="private-chat" /> }}
      />,
    );
    expect(screen.queryByText('Private list')).not.toBeInTheDocument();
    expect(screen.queryByText('Private detail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('private-chat')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_matter_counts')).not.toBeInTheDocument();
  });
  it('opens only authorized event-bound evidence and hides unrelated Intent diagnostics', () => {
    render(
      <MatterWorkspace
        scopes={[
          { id: 'p', label: 'Personal' },
          { id: 'g', label: 'Community' },
        ]}
        selectedScopeId="p"
        selectScope={jest.fn()}
        statistics={{ scopeId: 'p', total: 4, open: 2 }}
        list={{
          status: 'ready',
          scopeId: 'p',
          data: [{ id: 'a', title: 'Matter A', status: 'open' }],
        }}
        selectedId="a"
        detail={{
          status: 'ready',
          scopeId: 'p',
          data: {
            id: 'a',
            title: 'Matter A',
            status: 'open',
            summary: null,
            pendingEvents: 2,
            intents: [
              { id: '1', summary: 'Repair lift', sourceLabel: 'Meeting page 2' },
              { id: '2', summary: 'Arrange payment', sourceLabel: 'Meeting page 2' },
            ],
            timeline: [
              {
                id: 'meeting-event',
                type: 'observation_recorded',
                sequence: 1,
                occurredAt: '2026-12-01T00:00:00Z',
                evidence: [
                  { id: 'e1', label: 'Meeting record', state: 'pending' },
                  { id: 'e2', label: 'Quote', state: 'available' },
                ],
              },
            ],
          },
        }}
        selectMatter={selectMatter}
        openEvidence={openEvidence}
      />,
    );
    expect(screen.queryByText('Repair lift')).not.toBeInTheDocument();
    expect(screen.queryByText('Arrange payment')).not.toBeInTheDocument();
    expect(screen.queryByText('Meeting page 2')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('com_ui_matter_evidence'));
    expect(screen.getByRole('button', { name: 'Meeting record' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Quote' }));
    expect(openEvidence).toHaveBeenCalledWith('e2');
    expect(screen.queryByText('com_ui_matter_no_summary')).not.toBeInTheDocument();
  });
});

const syntheticPresentation: MatterWorkspaceProps = {
  scopes: [],
  selectedScopeId: 'synthetic-scope',
  selectScope: jest.fn(),
  list: { status: 'ready', scopeId: 'synthetic-scope', data: [] },
  selectedId: 'synthetic-matter',
  selectMatter: jest.fn(),
  detail: {
    status: 'ready',
    scopeId: 'synthetic-scope',
    data: { id: 'synthetic-matter', title: 'Synthetic timeline', status: 'open', summary: null },
  },
};

it('renders a single semantic rail with explicit source time and event-local references', () => {
  render(
    <MatterWorkspace
      {...syntheticPresentation}
      detail={{
        status: 'ready',
        scopeId: 'synthetic-scope',
        data: {
          id: 'synthetic-matter',
          title: 'Synthetic timeline',
          status: 'open',
          summary: null,
          timeline: [
            {
              id: 'event-source',
              type: 'observation_recorded',
              sequence: 1,
              occurredAt: '2026-12-07T01:00:00Z',
              sourceOccurredAt: '2026-12-06T02:00:00Z',
              sourceKinds: ['email_message'],
              sourceLocators: [
                {
                  kind: 'email_message',
                  sourceInstance: 'synthetic-source',
                  reference: 'synthetic-reference',
                  revision: 'a'.repeat(64),
                  occurredAt: '2026-12-06T02:00:00.000Z',
                },
              ],
            },
          ],
        },
      }}
    />,
  );
  const timeline = screen.getByRole('region', { name: 'com_ui_matter_timeline' });
  expect(timeline.querySelectorAll('ol')).toHaveLength(1);
  expect(timeline.querySelectorAll('li')).toHaveLength(1);
  expect(timeline.querySelector('li')).toHaveClass('border-l');
  expect(screen.getByText('com_ui_matter_source_event_date')).toBeVisible();
  expect(timeline.querySelector('time')).toHaveAttribute('datetime', '2026-12-06T02:00:00Z');
  expect(screen.getAllByText('com_ui_matter_source_email')[0]).toBeVisible();
  expect(screen.queryByText('com_ui_matter_recorded_date')).not.toBeInTheDocument();
  const disclosure = timeline.querySelector('details');
  expect(disclosure).not.toHaveAttribute('open');
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(disclosure).toHaveAttribute('open');
  expect(screen.getByText('com_ui_matter_source_open_unavailable')).toBeVisible();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.queryByText('synthetic-reference')).not.toBeInTheDocument();
});

it('labels record time separately and never guesses an unknown source from intent text', () => {
  render(
    <MatterWorkspace
      {...syntheticPresentation}
      detail={{
        status: 'ready',
        scopeId: 'synthetic-scope',
        data: {
          id: 'synthetic-matter',
          title: 'Synthetic timeline',
          status: 'open',
          summary: null,
          timeline: [
            {
              id: 'unknown-source',
              type: 'observation_recorded',
              sequence: 1,
              occurredAt: '2026-12-07T01:00:00Z',
              intentSummary: 'Email WhatsApp work order',
              sourceKinds: ['not-a-known-source'],
            },
          ],
        },
      }}
    />,
  );
  expect(screen.getByText('com_ui_matter_recorded_date')).toBeVisible();
  expect(screen.getByText('com_ui_matter_source_unavailable')).toBeVisible();
  expect(screen.queryByText('com_ui_matter_source_email')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_matter_source_whatsapp')).not.toBeInTheDocument();
  expect(screen.queryByText('Email WhatsApp work order')).not.toBeInTheDocument();
});

it('reports invalid date instead of rendering current time or an Invalid Date string', () => {
  render(
    <MatterWorkspace
      {...syntheticPresentation}
      detail={{
        status: 'ready',
        scopeId: 'synthetic-scope',
        data: {
          id: 'synthetic-matter',
          title: 'Synthetic timeline',
          status: 'open',
          summary: null,
          timeline: [
            { id: 'invalid-time', type: 'matter_created', sequence: 1, occurredAt: 'not-a-date' },
          ],
        },
      }}
    />,
  );
  expect(screen.getByText('com_ui_matter_date_unavailable')).toBeVisible();
  expect(screen.queryByText('Invalid Date')).not.toBeInTheDocument();
  expect(document.querySelector('time')).not.toBeInTheDocument();
});

it('accepts the legacy conversation history locator time without treating it as a stored-pair shape', () => {
  render(
    <MatterWorkspace
      {...syntheticPresentation}
      detail={{
        status: 'ready',
        scopeId: 'synthetic-scope',
        data: {
          id: 'synthetic-matter',
          title: 'Synthetic timeline',
          status: 'closed',
          summary: null,
          timeline: [
            {
              id: 'legacy-chat',
              type: 'observation_recorded',
              sequence: 1,
              occurredAt: '2026-12-07T01:00:00Z',
              sourceLocators: [
                {
                  kind: 'riverchat_message',
                  sourceInstance: 'synthetic',
                  reference: 'synthetic-reference',
                  revision: 'b'.repeat(64),
                  occurredAt: '2026-12-02T02:00:00.000Z',
                },
              ],
            },
          ],
        },
      }}
    />,
  );
  expect(screen.getByText('com_ui_matter_status_closed')).toBeVisible();
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(document.querySelector('details time')).toHaveAttribute(
    'datetime',
    '2026-12-02T02:00:00.000Z',
  );
});

it.each(['toString', 'constructor', '__proto__'])(
  'treats inherited source name %s as unavailable without crashing',
  (kind) => {
    render(
      <MatterWorkspace
        {...syntheticPresentation}
        detail={{
          status: 'ready',
          scopeId: 'synthetic-scope',
          data: {
            id: 'synthetic-matter',
            title: 'Synthetic timeline',
            status: 'open',
            summary: null,
            timeline: [
              {
                id: 'inherited-source',
                type: 'observation_recorded',
                sequence: 1,
                occurredAt: '2026-12-07T01:00:00Z',
                sourceKinds: [kind],
              },
            ],
          },
        }}
      />,
    );
    expect(screen.getByText('com_ui_matter_source_unavailable')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Synthetic timeline' })).toBeVisible();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  },
);

function verifiedSourceProps(sourceEvidence: MatterSourceEvidence[]): MatterWorkspaceProps {
  return {
    ...syntheticPresentation,
    detail: {
      status: 'ready',
      scopeId: 'synthetic-scope',
      data: {
        id: 'synthetic-matter',
        title: 'Synthetic source-backed event',
        status: 'open',
        summary: null,
        timeline: [
          {
            id: 'verified-event',
            type: 'observation_recorded',
            sequence: 1,
            occurredAt: '2026-12-07T01:00:00Z',
            sourceKinds: ['riverchat_message'],
            intentSummary: 'An inferred annotation must stay hidden',
            sourceEvidence,
          },
        ],
      },
    },
  };
}
const availableUserSource: MatterSourceEvidence = {
  status: 'available',
  sourceText: 'Synthetic original user message: inspect the reported leak.',
  conversationTarget: {
    kind: 'riverchat_conversation',
    conversationId: 'conversation/synthetic?value=1',
    sourceMessageId: 'source-user',
    responseMessageId: 'source-answer',
  },
};

it('renders verified user text as event content and opens only the encoded existing conversation route', () => {
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="/"
          element={<MatterWorkspace {...verifiedSourceProps([availableUserSource])} />}
        />
        <Route path="/c/:conversationId" element={<p>{'Existing conversation route reached'}</p>} />
      </Routes>
    </MemoryRouter>,
  );
  expect(
    screen.getByRole('heading', {
      name: /Synthetic original user message: inspect the reported leak/,
    }),
  ).toBeVisible();
  expect(screen.queryByText('An inferred annotation must stay hidden')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_matter_observation_event')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_matter_event_content_unavailable')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  const link = screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' });
  expect(link).toHaveAttribute('href', '/c/conversation%2Fsynthetic%3Fvalue%3D1');
  expect(link).not.toHaveAttribute('href', expect.stringContaining('messageId='));
  expect(screen.queryByText('com_ui_matter_source_open_unavailable')).not.toBeInTheDocument();
  fireEvent.click(link);
  expect(screen.getByText('Existing conversation route reached')).toBeVisible();
});

it('keeps unavailable source typed and shows one notice without fabricated text or links', () => {
  const props = verifiedSourceProps([{ status: 'unavailable' }, { status: 'unavailable' }]);
  render(<MatterWorkspace {...props} />);
  expect(screen.getAllByText('com_ui_matter_event_content_unavailable')).toHaveLength(1);
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_matter_original_message')).not.toBeInTheDocument();
});

it('preserves unavailable state alongside an available source and renders original markup as plain text', () => {
  const source = {
    ...availableUserSource,
    sourceText: 'Synthetic <script>alert("no execution")</script> original text',
  };
  render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([source, { status: 'unavailable' }])} />
    </MemoryRouter>,
  );
  expect(screen.getAllByText('com_ui_matter_event_content_unavailable')).toHaveLength(1);
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(screen.getAllByText(source.sourceText)).toHaveLength(2);
  expect(document.querySelector('script')).not.toBeInTheDocument();
  expect(screen.getAllByRole('link')).toHaveLength(1);
});

it('distinguishes a verified empty-text message from an unavailable source', () => {
  render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([{ ...availableUserSource, sourceText: '' }])} />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { name: /com_ui_matter_source_no_text/ })).toBeVisible();
  expect(screen.queryByText('com_ui_matter_event_content_unavailable')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(screen.getByRole('link')).toBeVisible();
});

it('removes prior verified text and source links when the typed source becomes unavailable', () => {
  const view = render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([availableUserSource])} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(screen.getByRole('link')).toBeVisible();
  view.rerender(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([{ status: 'unavailable' }])} />
    </MemoryRouter>,
  );
  expect(
    screen.queryByText('Synthetic original user message: inspect the reported leak.'),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(screen.getAllByText('com_ui_matter_event_content_unavailable')).toHaveLength(1);
});
