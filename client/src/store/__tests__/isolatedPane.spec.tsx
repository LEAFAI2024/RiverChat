/* eslint-disable i18next/no-literal-string */
import { RecoilRoot, useSetRecoilState } from 'recoil';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';
import { acquireIsolatedPane } from '~/hooks/Chat/paneIsolation';
import families from '../families';

function Driver() {
  const setConversation = useSetRecoilState(families.conversationByIndex(0));
  return (
    <button
      onClick={() =>
        setConversation({
          conversationId: 'saved',
          endpoint: 'openAI',
          model: 'model',
        } as TConversation)
      }
    >
      set conversation
    </button>
  );
}

it('does not write shared browser preferences for an isolated pane', () => {
  const setItem = jest.spyOn(Storage.prototype, 'setItem');
  const release = acquireIsolatedPane(0);
  try {
    render(
      <RecoilRoot>
        <Driver />
      </RecoilRoot>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'set conversation' }));
    expect(setItem).not.toHaveBeenCalled();
  } finally {
    release();
    setItem.mockRestore();
  }
});
