import type { WhatsAppMessage } from '../../../../../packages/data-provider/src/whatsapp';

/** Group adjacent photos for display without changing their source identity or order. */
export function groupPhotoMessages(items: WhatsAppMessage[]): WhatsAppMessage[][] {
  const groups: WhatsAppMessage[][] = [];
  let previous: WhatsAppMessage | undefined;
  let previousTime = Number.NaN;
  let previousDay: string | undefined;

  for (const message of items) {
    const date = new Date(message.timestamp);
    const time = date.getTime();
    const day = date.toDateString();
    const gap = time - previousTime;
    const sameSender =
      previous !== undefined &&
      (previous.senderId?.trim() && message.senderId?.trim()
        ? previous.senderId === message.senderId
        : previous.fromMe && message.fromMe);
    const merge =
      previous?.media?.type === 'image' &&
      message.media?.type === 'image' &&
      previous.replyTo === undefined &&
      message.replyTo === undefined &&
      previous.forwarded !== true &&
      message.forwarded !== true &&
      previous.chatId === message.chatId &&
      previous.fromMe === message.fromMe &&
      sameSender &&
      Number.isFinite(time) &&
      Number.isFinite(previousTime) &&
      gap >= 0 &&
      gap <= 60_000 &&
      day === previousDay;

    if (merge) groups[groups.length - 1].push(message);
    else groups.push([message]);
    previous = message;
    previousTime = time;
    previousDay = day;
  }

  return groups;
}
