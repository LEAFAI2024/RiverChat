import { act, cleanup, render, screen } from '@testing-library/react';
import { useWhatsAppMedia } from '~/data-provider/Leaf/whatsappMedia';
import QuoteImage from './QuoteImage';

jest.mock('~/data-provider/Leaf/whatsappMedia', () => ({ useWhatsAppMedia: jest.fn() }));

const media = jest.mocked(useWhatsAppMedia);
const props = { userId: 'user', accountId: 'account', chatId: 'chat', messageId: 'image' };

test('loads only when visible and releases the image when the scope closes', () => {
  const observerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
  const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  let callback: IntersectionObserverCallback | undefined;
  class Observer {
    constructor(fn: IntersectionObserverCallback) {
      callback = fn;
    }

    observe() {}
    disconnect() {}
  }
  const revoke = jest.fn();
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: Observer,
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:quote'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke });
  const blob = new Blob(['image'], { type: 'image/png' });
  media.mockImplementation(
    (_user, _account, _chat, _message, options) =>
      ({ active: true, data: options?.enabled ? blob : undefined }) as ReturnType<
        typeof useWhatsAppMedia
      >,
  );
  try {
    const view = render(<QuoteImage {...props} />);
    expect(media.mock.lastCall?.[4]).toMatchObject({ enabled: false, automatic: true });
    act(() =>
      callback?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      ),
    );
    expect(media.mock.lastCall?.[4]).toMatchObject({ enabled: true, automatic: true });
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:quote');
    media.mockReturnValue({ active: false, data: undefined } as ReturnType<
      typeof useWhatsAppMedia
    >);
    view.rerender(<QuoteImage {...props} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(revoke).toHaveBeenCalledWith('blob:quote');
  } finally {
    cleanup();
    if (observerDescriptor)
      Object.defineProperty(globalThis, 'IntersectionObserver', observerDescriptor);
    else Reflect.deleteProperty(globalThis, 'IntersectionObserver');
    if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
    jest.clearAllMocks();
  }
});

test('does not render a non-image blob as a thumbnail', () => {
  media.mockReturnValue({
    active: true,
    data: new Blob(['data'], { type: 'application/pdf' }),
  } as ReturnType<typeof useWhatsAppMedia>);
  render(<QuoteImage {...props} />);
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  jest.clearAllMocks();
});
