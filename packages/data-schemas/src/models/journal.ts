import { createNotebookDailyLogRevocationModel } from './notebookDailyLogRevocation';
import { createConversationModel } from './convo';
import { createNotebookModel } from './notebook';
import { createMessageModel } from './message';

/** Notebook operations need only their journal and the two original-source collections. */
export function createNotebookModels(mongoose: typeof import('mongoose')): {
  Notebook: ReturnType<typeof createNotebookModel>;
  Message: ReturnType<typeof createMessageModel>;
  Conversation: ReturnType<typeof createConversationModel>;
  NotebookDailyLogRevocation: ReturnType<typeof createNotebookDailyLogRevocationModel>;
} {
  return {
    Notebook: createNotebookModel(mongoose),
    Message: createMessageModel(mongoose),
    Conversation: createConversationModel(mongoose),
    NotebookDailyLogRevocation: createNotebookDailyLogRevocationModel(mongoose),
  };
}
