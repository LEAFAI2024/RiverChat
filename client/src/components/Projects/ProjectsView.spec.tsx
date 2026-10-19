import React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { useProjectsInfiniteQuery } from '~/data-provider';
import ProjectsView from './ProjectsView';

jest.mock('~/data-provider', () => ({ useProjectsInfiniteQuery: jest.fn() }));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('~/utils', () => ({ cn: (...values: string[]) => values.filter(Boolean).join(' ') }));
jest.mock('@librechat/client', () => ({
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => (
    <button {...props}>{children}</button>
  ),
  buttonVariants: () => '',
  Skeleton: () => <span data-testid="loading" />,
  DropdownPopup: () => null,
}));
jest.mock('./ProjectsNavBar', () => () => <header data-testid="projects-header" />);
jest.mock('./ProjectCreateDialog', () => () => null);
jest.mock('./ProjectEditDialog', () => () => null);
jest.mock('./ProjectDeleteDialog', () => () => null);
const mount = () =>
  render(
    <MemoryRouter>
      <ProjectsView />
    </MemoryRouter>,
  );

describe('Project list read failure', () => {
  it('does not report a failed read as an empty successful list and retries locally', () => {
    const refetch = jest.fn();
    (useProjectsInfiniteQuery as jest.Mock).mockReturnValue({
      isError: true,
      isLoading: false,
      isFetching: false,
      refetch,
    });
    mount();
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_error_connection');
    expect(screen.queryByText('com_ui_no_projects')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('does not repeatedly request a failed next page while its sentinel stays visible', () => {
    const fetchNextPage = jest.fn();
    const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
    class TriggeringObserver implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '';
      readonly thresholds: ReadonlyArray<number> = [];

      constructor(private readonly callback: IntersectionObserverCallback) {}

      observe(target: Element) {
        this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this);
      }

      disconnect() {}
      unobserve() {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    }

    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      value: TriggeringObserver,
    });
    try {
      (useProjectsInfiniteQuery as jest.Mock).mockReturnValue({
        isError: true,
        isLoading: false,
        isFetching: false,
        isFetchingNextPage: false,
        hasNextPage: true,
        fetchNextPage,
        data: { pages: [{ projects: [], nextCursor: 'next' }] },
        refetch: jest.fn(),
      });
      mount();
      expect(fetchNextPage).not.toHaveBeenCalled();
    } finally {
      if (originalObserver) {
        Object.defineProperty(globalThis, 'IntersectionObserver', originalObserver);
      } else {
        Reflect.deleteProperty(globalThis, 'IntersectionObserver');
      }
    }
  });

  it('preserves already-read projects during a failed background refresh', () => {
    (useProjectsInfiniteQuery as jest.Mock).mockReturnValue({
      isError: true,
      isLoading: false,
      isFetching: true,
      data: {
        pages: [
          {
            projects: [{ _id: 'owned', name: 'Known project', conversationCount: 0 }],
            nextCursor: null,
          },
        ],
      },
      refetch: jest.fn(),
    });
    mount();
    expect(screen.getByText('Known project')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_loading' })).toBeDisabled();
  });

  it('shows the empty state only after a successful empty read', () => {
    (useProjectsInfiniteQuery as jest.Mock).mockReturnValue({
      isError: false,
      isLoading: false,
      data: { pages: [{ projects: [], nextCursor: null }] },
    });
    mount();
    expect(screen.getByText('com_ui_no_projects')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
