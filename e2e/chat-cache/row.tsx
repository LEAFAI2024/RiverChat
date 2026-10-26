import type { ThreadRow } from '../../client/src/utils/thread';
export default function SyntheticRow({ row }: { row: ThreadRow }) {
  const message = row.message;
  return (
    <article id={message.messageId} className="message-render" data-row={message.messageId}>
      <strong>{message.messageId}</strong>
      <p>{message.text}</p>
      {message.text.startsWith('image:') && (
        <img alt="Synthetic delayed image" src={`/fixture/image.svg?id=${message.messageId}`} />
      )}
    </article>
  );
}
