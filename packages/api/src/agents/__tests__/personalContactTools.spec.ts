import { askUserQuestions } from '@librechat/agents';
import type { PersonalContactAssistantPort } from '../personalContactTools';
import {
  createPersonalContactAssistantTool,
  PERSONAL_CONTACT_CARD_TOOL_NAME,
} from '../personalContactTools';

const candidate = {
  displayName: 'Lin Shih Wei',
  organization: 'Lian Shun Technology (M) Sdn Bhd',
  jobTitle: 'General Manager',
  phones: [{ label: 'mobile', value: '+60 16 415 4938' }],
  emails: [{ value: 'linsw@leaf.com.my' }],
  addresses: [{ value: 'Shah Alam, Selangor, Malaysia' }],
  websites: [{ value: 'https://leaf.com.my' }],
};

function createAskQuestions(answer: string) {
  const askQuestions: jest.MockedFunction<typeof askUserQuestions> = jest.fn<
    ReturnType<typeof askUserQuestions>,
    Parameters<typeof askUserQuestions>
  >(() => ({ answers: { save_role: answer } }));
  return askQuestions;
}

const toolConfig = {
  toolCall: { id: 'card-call-1', name: PERSONAL_CONTACT_CARD_TOOL_NAME, args: candidate },
};

describe('Personal contact business card assistant tool', () => {
  test('shows the extracted candidate and requires an explicit save choice before writing', async () => {
    const createContact = jest.fn<
      ReturnType<PersonalContactAssistantPort['createContact']>,
      Parameters<PersonalContactAssistantPort['createContact']>
    >();
    const askQuestions = createAskQuestions('do_not_save');
    const tool = createPersonalContactAssistantTool({ createContact }, askQuestions);

    await expect(tool.invoke(candidate, toolConfig)).resolves.toMatchObject({
      content: JSON.stringify({ status: 'not_saved' }),
    });

    expect(askQuestions).toHaveBeenCalledWith(
      {
        questions: [
          expect.objectContaining({
            id: 'save_role',
            options: expect.arrayContaining([
              { label: "Don't save this contact", value: 'do_not_save' },
            ]),
            description: expect.stringContaining('Name: Lin Shih Wei'),
          }),
        ],
      },
      { toolCallId: 'card-call-1' },
    );
    expect(createContact).not.toHaveBeenCalled();
  });

  test('creates only the confirmed Personal contact with the user-selected role', async () => {
    const createContact = jest
      .fn<
        ReturnType<PersonalContactAssistantPort['createContact']>,
        Parameters<PersonalContactAssistantPort['createContact']>
      >()
      .mockResolvedValue({ id: 'contact-1', displayName: 'Lin Shih Wei' });
    const askQuestions = createAskQuestions('save:supplier/vendor');
    const tool = createPersonalContactAssistantTool({ createContact }, askQuestions);

    await expect(tool.invoke(candidate, toolConfig)).resolves.toMatchObject({
      content: JSON.stringify({
        status: 'created',
        displayName: 'Lin Shih Wei',
        relationshipRole: 'supplier/vendor',
      }),
    });
    expect(createContact).toHaveBeenCalledWith(
      {
        ...candidate,
        sourceKind: 'business_card',
        relationshipRoles: ['supplier/vendor'],
      },
      'card-call-1',
    );
    expect(JSON.stringify(createContact.mock.calls[0]?.[0])).not.toContain('ownerId');
  });

  test('accepts a custom role only when the user includes the explicit save prefix', async () => {
    const createContact = jest
      .fn<
        ReturnType<PersonalContactAssistantPort['createContact']>,
        Parameters<PersonalContactAssistantPort['createContact']>
      >()
      .mockResolvedValue({ id: 'contact-1', displayName: 'Lin Shih Wei' });
    const askQuestions = createAskQuestions('save:committee member');
    const tool = createPersonalContactAssistantTool({ createContact }, askQuestions);

    await tool.invoke(candidate, toolConfig);

    expect(createContact).toHaveBeenCalledWith(
      expect.objectContaining({ relationshipRoles: ['committee member'] }),
      'card-call-1',
    );
  });

  test('does not create for an unconfirmed free-form answer', async () => {
    const createContact = jest.fn<
      ReturnType<PersonalContactAssistantPort['createContact']>,
      Parameters<PersonalContactAssistantPort['createContact']>
    >();
    const tool = createPersonalContactAssistantTool(
      { createContact },
      createAskQuestions('yes, add this person as a customer'),
    );

    await expect(tool.invoke(candidate, toolConfig)).resolves.toMatchObject({
      content: JSON.stringify({ status: 'not_saved' }),
    });
    expect(createContact).not.toHaveBeenCalled();
  });

  test('rejects missing names and model-supplied owner identifiers before asking or writing', async () => {
    const createContact = jest.fn<
      ReturnType<PersonalContactAssistantPort['createContact']>,
      Parameters<PersonalContactAssistantPort['createContact']>
    >();
    const askQuestions = createAskQuestions('save:customer');
    const tool = createPersonalContactAssistantTool({ createContact }, askQuestions);

    await expect(tool.invoke({ ...candidate, displayName: ' ' }, toolConfig)).rejects.toThrow();
    await expect(tool.invoke({ ...candidate, ownerId: 'user-2' }, toolConfig)).rejects.toThrow();

    expect(askQuestions).not.toHaveBeenCalled();
    expect(createContact).not.toHaveBeenCalled();
  });

  test('fails closed when the runtime cannot identify a resumable tool call', async () => {
    const createContact = jest.fn<
      ReturnType<PersonalContactAssistantPort['createContact']>,
      Parameters<PersonalContactAssistantPort['createContact']>
    >();
    const askQuestions = createAskQuestions('save:customer');
    const tool = createPersonalContactAssistantTool({ createContact }, askQuestions);

    await expect(tool.invoke(candidate)).resolves.toBe('PERSONAL_CONTACT_CONFIRMATION_UNAVAILABLE');
    expect(askQuestions).not.toHaveBeenCalled();
    expect(createContact).not.toHaveBeenCalled();
  });
});
