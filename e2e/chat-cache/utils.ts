export const cn = (...items: Array<string | boolean | null | undefined>) =>
  items.filter(Boolean).join(' ');
const notUsed = () => {
  throw new Error('This fixture does not implement unrelated app services');
};
export const beginMessagesReplyFetch = notUsed;
export const completeMessagesReplyFetch = notUsed;
export const findConvoInAllQueries = notUsed;
export const isNotFoundError = notUsed;
export const logger = { warn: console.warn };
