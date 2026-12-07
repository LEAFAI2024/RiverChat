import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { MatterSourceEvidence, MatterSourceLocator } from 'librechat-data-provider';
import type { ComponentProps, ReactNode } from 'react';
import type { MatterWorkspaceProps } from './Matter';
import { formatDisplayDateTime } from '~/utils/date';
import MatterWorkspace from './Matter';

let mockReadableLabels = false;

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, values?: { score?: number; number?: number }) => {
    if (mockReadableLabels) {
      const labels = jest.requireActual<Record<string, string>>('~/locales/en/translation.json');
      return values?.number
        ? labels[key].replace('{{number}}', String(values.number))
        : labels[key];
    }
    return values?.score ? `${key} ${values.score}/5` : key;
  },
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
  expect(screen.queryByText('com_ui_matter_source_event_date')).not.toBeInTheDocument();
  expect(timeline.querySelector('time')).toHaveAttribute('datetime', '2026-12-06T02:00:00Z');
  expect(screen.getAllByText('com_ui_matter_source_email').at(-1)).toBeVisible();
  const summary = timeline.querySelector('summary');
  expect(summary?.querySelectorAll(':scope > span')).toHaveLength(2);
  expect(summary?.querySelector('time')).toHaveAttribute('datetime', '2026-12-06T02:00:00Z');
  expect(summary?.querySelector(':scope > span:first-child')).toHaveTextContent(
    'com_ui_matter_evidence',
  );
  expect(summary?.querySelector(':scope > span:last-child')).toHaveTextContent(
    'com_ui_matter_source_email',
  );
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
  expect(
    Array.from(document.querySelectorAll('details time')).some(
      (time) => time.getAttribute('datetime') === '2026-12-02T02:00:00.000Z',
    ),
  ).toBe(true);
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

function verifiedSourceProps(
  sourceEvidence: MatterSourceEvidence[],
  sourceLocators = sourceEvidence.flatMap((source, index): MatterSourceLocator[] =>
    source.status === 'available'
      ? [
          {
            kind: 'riverchat_message',
            sourceInstance: 'synthetic-source',
            conversationId: source.conversationTarget.conversationId,
            messageId: source.conversationTarget.sourceMessageId,
            responseMessageId: source.conversationTarget.responseMessageId,
            sourceCreatedAt: `2026-12-0${index + 1}T02:00:00.000Z`,
            responseCreatedAt: `2026-12-0${index + 1}T02:01:00.000Z`,
            revision: `${index + 1}`.repeat(64),
            responseRevision: `${index + 1}`.repeat(64),
            segmentKey: `synthetic-segment-${index + 1}`,
          },
        ]
      : [],
  ),
): MatterWorkspaceProps {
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
            sourceLocators,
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

it('pairs reordered chat evidence with its own source time and conversation by IDs', () => {
  const sources = [1, 2, 3, 4].map((id) => ({
    ...availableUserSource,
    sourceText: `Synthetic source ${id}`,
    conversationTarget: {
      ...availableUserSource.conversationTarget,
      conversationId: `conversation-${id}`,
      sourceMessageId: `source-${id}`,
      responseMessageId: `response-${id}`,
    },
  }));
  const locators = [3, 1, 4, 2].map(
    (id): MatterSourceLocator => ({
      kind: 'riverchat_message',
      sourceInstance: 'synthetic-source',
      conversationId: `conversation-${id}`,
      messageId: `source-${id}`,
      responseMessageId: `response-${id}`,
      sourceCreatedAt: `2026-12-0${id}T02:00:00.000Z`,
      responseCreatedAt: `2026-12-0${id}T02:01:00.000Z`,
      revision: `${id}`.repeat(64),
      responseRevision: `${id}`.repeat(64),
      segmentKey: `synthetic-segment-${id}`,
    }),
  );
  render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps(sources, locators)} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  for (const id of [1, 2, 3, 4]) {
    const text = screen.getByText(`Synthetic source ${id}`, { selector: 'blockquote' });
    const item = text.closest('.min-w-0.space-y-2');
    expect(item?.querySelector('time')).toHaveAttribute('datetime', `2026-12-0${id}T02:00:00.000Z`);
    expect(item?.querySelector('a')).toHaveAttribute('href', `/c/conversation-${id}`);
  }
});

it('keeps an unavailable middle source in place without shifting neighboring metadata', () => {
  const sources: MatterSourceEvidence[] = [
    {
      ...availableUserSource,
      sourceText: 'Source before unavailable item',
      conversationTarget: {
        ...availableUserSource.conversationTarget,
        conversationId: 'conversation-before',
        sourceMessageId: 'source-before',
        responseMessageId: 'response-before',
      },
    },
    { status: 'unavailable' },
    {
      ...availableUserSource,
      sourceText: 'Source after unavailable item',
      conversationTarget: {
        ...availableUserSource.conversationTarget,
        conversationId: 'conversation-after',
        sourceMessageId: 'source-after',
        responseMessageId: 'response-after',
      },
    },
  ];
  const locators: MatterSourceLocator[] = [
    {
      kind: 'riverchat_message',
      sourceInstance: 'synthetic-source',
      conversationId: 'conversation-after',
      messageId: 'source-after',
      responseMessageId: 'response-after',
      sourceCreatedAt: '2026-12-03T02:00:00.000Z',
      responseCreatedAt: '2026-12-03T02:01:00.000Z',
      revision: 'c'.repeat(64),
      responseRevision: 'd'.repeat(64),
      segmentKey: 'segment-after',
    },
    {
      kind: 'riverchat_message',
      sourceInstance: 'synthetic-source',
      conversationId: 'conversation-before',
      messageId: 'source-before',
      responseMessageId: 'response-before',
      sourceCreatedAt: '2026-12-01T02:00:00.000Z',
      responseCreatedAt: '2026-12-01T02:01:00.000Z',
      revision: 'a'.repeat(64),
      responseRevision: 'b'.repeat(64),
      segmentKey: 'segment-before',
    },
  ];
  render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps(sources, locators)} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(screen.getByText('com_ui_matter_event_content_unavailable')).toBeVisible();
  for (const [label, href, date] of [
    ['Source before unavailable item', '/c/conversation-before', '2026-12-01T02:00:00.000Z'],
    ['Source after unavailable item', '/c/conversation-after', '2026-12-03T02:00:00.000Z'],
  ]) {
    const text = screen.getByText(label, { selector: 'blockquote' });
    const item = text.closest('.min-w-0.space-y-2');
    expect(item?.querySelector('time')).toHaveAttribute('datetime', date);
    expect(item?.querySelector('a')).toHaveAttribute('href', href);
  }
});

it('renders verified user text and leaves the Matter view open when its source link is activated', () => {
  const onOpenConversation = jest.fn();
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="/"
          element={
            <MatterWorkspace
              {...verifiedSourceProps([availableUserSource])}
              onOpenConversation={onOpenConversation}
            />
          }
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
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(link).not.toHaveAttribute('href', expect.stringContaining('messageId='));
  expect(screen.queryByText('com_ui_matter_source_open_unavailable')).not.toBeInTheDocument();
  fireEvent.click(link);
  expect(onOpenConversation).not.toHaveBeenCalled();
  expect(screen.queryByText('Existing conversation route reached')).not.toBeInTheDocument();
  expect(
    screen.getByRole('heading', {
      name: /Synthetic original user message: inspect the reported leak/,
    }),
  ).toBeVisible();
  expect(document.querySelector('details[open]')).toBeInTheDocument();
  expect(
    screen.getByText(availableUserSource.sourceText, { selector: 'blockquote' }),
  ).toBeVisible();
});

it.each([
  ['Ctrl-click', { button: 0, ctrlKey: true }],
  ['Command-click', { button: 0, metaKey: true }],
  ['middle-click', { button: 1 }],
] as const)('leaves %s Source activation to the browser', (_method, clickOptions) => {
  const onOpenConversation = jest.fn();
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="/"
          element={
            <MatterWorkspace
              {...verifiedSourceProps([availableUserSource])}
              onOpenConversation={onOpenConversation}
            />
          }
        />
        <Route path="/c/:conversationId" element={<p>{'Conversation route'}</p>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  const link = screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' });
  const click = new MouseEvent('click', { bubbles: true, cancelable: true, ...clickOptions });
  link.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(false);
  expect(onOpenConversation).not.toHaveBeenCalled();
  expect(screen.queryByText('Conversation route')).not.toBeInTheDocument();
});

it('keeps unavailable source typed and shows one notice without fabricated text or links', () => {
  const props = verifiedSourceProps([{ status: 'unavailable' }, { status: 'unavailable' }]);
  render(<MatterWorkspace {...props} />);
  expect(screen.getAllByText('com_ui_matter_event_content_unavailable')).toHaveLength(2);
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
  expect(screen.getAllByText('com_ui_matter_source_chat')).toHaveLength(2);
  const summary = document.querySelector('summary');
  expect(summary?.querySelectorAll(':scope > span')).toHaveLength(2);
  expect(summary?.querySelector(':scope > span:last-child')).toHaveTextContent(
    'com_ui_matter_source_chat',
  );
  expect(summary?.querySelector(':scope > span:last-child')).toHaveTextContent(
    'Synthetic <script>alert("no execution")</script> original text',
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(screen.getAllByText(source.sourceText)).toHaveLength(3);
  expect(document.querySelector('details[open]')?.textContent).toContain(
    'com_ui_matter_source_conversation',
  );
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

it('shows only the verified author beside the inline Source link and source timestamp', () => {
  const displayName = 'Synthetic verified author with a long name '.repeat(5).trim();
  const source: MatterSourceEvidence = {
    ...availableUserSource,
    author: { kind: 'user', displayName },
  };
  render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([source])} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  const author = screen.getByText(displayName);
  const header = author.parentElement;
  const link = screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' });
  expect(header).toContainElement(link);
  expect(header?.querySelector('time')).toHaveAttribute('datetime', '2026-12-01T02:00:00.000Z');
  expect(author).toHaveClass('min-w-0', 'max-w-full', 'break-words');
  expect(link).toHaveTextContent('com_ui_matter_source_link');
  expect(link.querySelector('[aria-hidden="true"]')).toHaveTextContent('▸');
  expect(link.closest('summary')).toBeNull();
  expect(screen.queryByText('com_ui_matter_open_conversation')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_matter_source_conversation')).not.toBeInTheDocument();
  expect(screen.getByText(source.sourceText, { selector: 'blockquote' })).toBeVisible();
});

it('keeps the Conversation label when verified author metadata is absent without guessing from text', () => {
  const source = {
    ...availableUserSource,
    sourceText: 'From Synthetic Sender <sender@example.test>',
  };
  render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([source])} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  const link = screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' });
  expect(link.parentElement).toHaveTextContent('com_ui_matter_source_conversation');
  expect(link.parentElement).not.toHaveTextContent('Synthetic Sender');
  expect(link.parentElement).not.toHaveTextContent('sender@example.test');
});

it('removes the verified author and Source link when source access becomes unavailable', () => {
  const source: MatterSourceEvidence = {
    ...availableUserSource,
    author: { kind: 'user', displayName: 'Synthetic revoked author' },
  };
  const view = render(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([source])} />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByText('com_ui_matter_evidence'));
  expect(screen.getByText('Synthetic revoked author')).toBeVisible();
  view.rerender(
    <MemoryRouter>
      <MatterWorkspace {...verifiedSourceProps([{ status: 'unavailable' }])} />
    </MemoryRouter>,
  );
  expect(screen.queryByText('Synthetic revoked author')).not.toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('keeps expanded Matter evidence visible after keyboard activation of its native Source link', async () => {
  const user = userEvent.setup();
  const onOpenConversation = jest.fn();
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route
          path="/"
          element={
            <MatterWorkspace
              {...verifiedSourceProps([availableUserSource])}
              onOpenConversation={onOpenConversation}
            />
          }
        />
        <Route path="/c/:conversationId" element={<p>{'Source conversation reached'}</p>} />
      </Routes>
    </MemoryRouter>,
  );
  await user.click(screen.getByText('com_ui_matter_evidence'));
  const link = screen.getByRole('link', { name: 'com_ui_matter_open_source_conversation' });
  expect(link).toHaveAttribute('target', '_blank');
  expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  link.focus();
  expect(link).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(link.tagName).toBe('A');
  expect(onOpenConversation).not.toHaveBeenCalled();
  expect(screen.queryByText('Source conversation reached')).not.toBeInTheDocument();
  expect(document.querySelector('details[open]')).toBeInTheDocument();
  expect(
    screen.getByText(availableUserSource.sourceText, { selector: 'blockquote' }),
  ).toBeVisible();
});

describe('readable expanded source attribution', () => {
  beforeEach(() => {
    mockReadableLabels = true;
  });
  afterEach(() => {
    mockReadableLabels = false;
  });

  it.each([
    ['verified author', ['Synthetic Author']],
    ['missing author', [null]],
    ['multiple sources', ['Synthetic First Author', null, 'Synthetic Third Author']],
  ] as const)(
    'omits repeated labels for %s while retaining source attribution and original text',
    (_case, authors) => {
      const sources: MatterSourceEvidence[] = authors.map((author, index) => ({
        ...availableUserSource,
        sourceText: `Synthetic exact original text ${index + 1}`,
        conversationTarget: {
          ...availableUserSource.conversationTarget,
          conversationId: `synthetic-conversation-${index + 1}`,
          sourceMessageId: `synthetic-message-${index + 1}`,
          responseMessageId: `synthetic-reply-${index + 1}`,
        },
        ...(author ? { author: { kind: 'user' as const, displayName: author } } : {}),
      }));
      render(
        <MemoryRouter>
          <MatterWorkspace {...verifiedSourceProps(sources)} />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByText('Evidence'));
      authors.forEach((author, index) => {
        const text = screen.getByText(`Synthetic exact original text ${index + 1}`, {
          selector: 'blockquote',
        });
        const sourceItem = text.parentElement!;
        const header = sourceItem.firstElementChild!;
        expect(sourceItem.children).toHaveLength(2);
        expect(sourceItem.lastElementChild).toBe(text);
        expect(header).toHaveTextContent(author ?? 'Conversation');
        const link = within(sourceItem).getByRole('link', {
          name: `Open source conversation for original message ${index + 1} in a new tab`,
        });
        expect(link).toHaveTextContent('▸Source');
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        expect(header).toContainElement(link);
        expect(link).toHaveAttribute('href', `/c/synthetic-conversation-${index + 1}`);
        expect(header.querySelector('time')).toHaveAttribute(
          'datetime',
          `2026-12-0${index + 1}T02:00:00.000Z`,
        );
        expect(within(sourceItem).queryByText('Original message')).not.toBeInTheDocument();
        expect(within(sourceItem).queryByText('Open conversation')).not.toBeInTheDocument();
        expect(sourceItem.querySelector(':scope > p')).toBeNull();
        expect(text).toBeVisible();
      });
    },
  );
});
