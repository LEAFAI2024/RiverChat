import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import type * as t from 'librechat-data-provider';
import { getAgentAvatarUrl, getContactDisplayName, renderAgentAvatar } from '../agents';

// Mock the Feather icon from lucide-react
jest.mock('lucide-react', () => ({
  Feather: ({ className, strokeWidth, ...props }: any) => (
    <svg
      data-testid="feather-icon"
      className={className}
      data-stroke-width={strokeWidth}
      {...props}
    >
      <title>{/* eslint-disable-line i18next/no-literal-string */}Feather Icon</title>
    </svg>
  ),
}));

describe('Agent Utilities', () => {
  describe('getAgentAvatarUrl', () => {
    it('should return null for null agent', () => {
      expect(getAgentAvatarUrl(null)).toBeNull();
    });

    it('should return null for undefined agent', () => {
      expect(getAgentAvatarUrl(undefined)).toBeNull();
    });

    it('should return null for agent without avatar', () => {
      const agent = { id: '1', name: 'Test Agent' } as t.Agent;
      expect(getAgentAvatarUrl(agent)).toBeNull();
    });

    it('should return string avatar directly', () => {
      const agent = {
        id: '1',
        name: 'Test Agent',
        avatar: '/path/to/avatar.png',
      } as unknown as t.Agent;
      expect(getAgentAvatarUrl(agent)).toBe('/path/to/avatar.png');
    });

    it('should extract filepath from object avatar', () => {
      const agent = {
        id: '1',
        name: 'Test Agent',
        avatar: { filepath: '/path/to/object-avatar.png' },
      } as t.Agent;
      expect(getAgentAvatarUrl(agent)).toBe('/path/to/object-avatar.png');
    });

    it('should return null for object avatar without filepath', () => {
      const agent = {
        id: '1',
        name: 'Test Agent',
        avatar: { someOtherProperty: 'value' },
      } as any;
      expect(getAgentAvatarUrl(agent)).toBeNull();
    });
  });

  describe('renderAgentAvatar', () => {
    it('should render image when avatar URL exists', () => {
      const agent = {
        id: '1',
        name: 'Test Agent',
        avatar: '/test-avatar.png',
      } as unknown as t.Agent;

      render(<div>{renderAgentAvatar(agent)}</div>);

      const img = screen.getByAltText('Test Agent avatar');
      expect(img).toBeInTheDocument();
      expect(img).toHaveAttribute('src', '/test-avatar.png');
      expect(img).toHaveClass('rounded-full', 'object-cover', 'shadow-lg');
    });

    it('renders the default assistant face when no avatar is configured', () => {
      const agent = {
        id: '1',
        name: 'Test Agent',
      } as t.Agent;

      const { container } = render(<div>{renderAgentAvatar(agent)}</div>);
      expect(container.querySelector('svg[data-mood="neutral"]')).toBeInTheDocument();
    });

    it('provides distinct default faces for Staff and Operating agents', () => {
      const { container } = render(
        <>
          {renderAgentAvatar({ id: 'staff', name: 'Staff Agent' } as t.Agent)}
          {renderAgentAvatar({ id: 'operations', name: 'Operating Agent' } as t.Agent)}
        </>,
      );
      expect(container.querySelector('svg[data-mood="happy"]')).toBeInTheDocument();
      expect(container.querySelector('svg[data-mood="playful"]')).toBeInTheDocument();
    });

    it('should apply different size classes', () => {
      const agent = {
        id: '1',
        name: 'Test Agent',
        avatar: '/test-avatar.png',
      } as unknown as t.Agent;

      const { rerender } = render(<div>{renderAgentAvatar(agent, { size: 'sm' })}</div>);
      expect(screen.getByAltText('Test Agent avatar')).toHaveClass('h-12', 'w-12');

      rerender(<div>{renderAgentAvatar(agent, { size: 'lg' })}</div>);
      expect(screen.getByAltText('Test Agent avatar')).toHaveClass('h-20', 'w-20');

      rerender(<div>{renderAgentAvatar(agent, { size: 'xl' })}</div>);
      expect(screen.getByAltText('Test Agent avatar')).toHaveClass('h-24', 'w-24');
    });

    it('should apply custom className', () => {
      const agent = {
        id: '1',
        name: 'Test Agent',
        avatar: '/test-avatar.png',
      } as unknown as t.Agent;

      render(<div>{renderAgentAvatar(agent, { className: 'custom-class' })}</div>);

      const container = screen.getByAltText('Test Agent avatar').parentElement;
      expect(container).toHaveClass('custom-class');
    });
  });

  describe('getContactDisplayName', () => {
    const makeAgent = (fields: Partial<Pick<t.Agent, 'support_contact' | 'authorName'>>) =>
      ({ id: 'agent-1', name: 'Test Agent', ...fields }) as unknown as t.Agent;

    it.each([null, undefined])('returns null when the agent is %s', (agent) => {
      expect(getContactDisplayName(agent)).toBeNull();
    });

    it('prefers the support contact name over author name and email', () => {
      expect(
        getContactDisplayName(
          makeAgent({
            support_contact: { name: 'Support Team', email: 'support@example.com' },
            authorName: 'John Doe',
          }),
        ),
      ).toBe('Support Team');
    });

    it('uses the author name before the support contact email', () => {
      expect(
        getContactDisplayName(
          makeAgent({
            support_contact: { email: 'support@example.com' },
            authorName: 'John Doe',
          }),
        ),
      ).toBe('John Doe');
    });

    it('uses the support contact email when no name is available', () => {
      expect(
        getContactDisplayName(makeAgent({ support_contact: { email: 'support@example.com' } })),
      ).toBe('support@example.com');
    });

    it('returns null when no support contact or author name is available', () => {
      expect(getContactDisplayName(makeAgent({}))).toBeNull();
    });
  });

  // Tests for hardcoded category functions removed - now using database-driven categories
});
