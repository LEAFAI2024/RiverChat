import { render, screen } from '@testing-library/react';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { FavoriteModel } from '~/store/favorites';
import FavoriteItem from '../FavoriteItem';

jest.mock('~/data-provider/Leaf/useSpecialAgent', () => ({
  __esModule: true,
  default: () => async () => false,
}));

jest.mock('@librechat/client', () => ({
  ...jest.requireActual('@librechat/client'),
  useToastContext: () => ({ showToast: jest.fn() }),
}));

/** Model favorites use LEAF branding regardless of provider icon configuration. */
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useFavorites: () => ({
    removeFavoriteAgent: jest.fn(),
    removeFavoriteModel: jest.fn(),
    removeFavoriteSpec: jest.fn(),
  }),
}));

const endpointsConfig: TEndpointsConfig = {
  AnthropicClaude: { iconURL: 'anthropic', order: 0 },
  MetaLlama: { iconURL: '/assets/meta-llama.png', order: 1 },
};

const claudeModel: FavoriteModel = {
  model: 'claude-sonnet-4-5',
  endpoint: 'AnthropicClaude',
};

const llamaModel: FavoriteModel = {
  model: 'llama3-3-70b-instruct',
  endpoint: 'MetaLlama',
};

describe('FavoriteItem type="model" LEAF icon', () => {
  it('uses the LEAF icon with a named provider icon', () => {
    render(<FavoriteItem type="model" item={claudeModel} endpointsConfig={endpointsConfig} />);
    expect(screen.getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      '/assets/leaf-chat-logo.jpg',
    );
  });

  it('uses the LEAF icon with a custom provider image', () => {
    render(<FavoriteItem type="model" item={llamaModel} endpointsConfig={endpointsConfig} />);
    expect(screen.getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      '/assets/leaf-chat-logo.jpg',
    );
  });

  it('uses the LEAF icon without provider configuration', () => {
    render(<FavoriteItem type="model" item={claudeModel} />);
    expect(screen.getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      '/assets/leaf-chat-logo.jpg',
    );
  });
});
