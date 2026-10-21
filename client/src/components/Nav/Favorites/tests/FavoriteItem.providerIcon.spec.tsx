import { render, screen } from '@testing-library/react';
import type { TEndpointsConfig } from 'librechat-data-provider';
import type { FavoriteModel } from '~/store/favorites';
import FavoriteItem from '../FavoriteItem';

/** Model favorites retain LEAF branding across provider configurations. */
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

describe('FavoriteItem type="model" LEAF art', () => {
  it('keeps LEAF art with a named provider icon', () => {
    render(<FavoriteItem type="model" item={claudeModel} endpointsConfig={endpointsConfig} />);
    expect(screen.getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      '/assets/leaf-chat-logo.jpg',
    );
  });

  it('keeps LEAF art with a custom provider image', () => {
    render(<FavoriteItem type="model" item={llamaModel} endpointsConfig={endpointsConfig} />);
    expect(screen.getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      '/assets/leaf-chat-logo.jpg',
    );
  });

  it('keeps LEAF art without provider configuration', () => {
    render(<FavoriteItem type="model" item={claudeModel} />);
    expect(screen.getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      '/assets/leaf-chat-logo.jpg',
    );
  });
});
