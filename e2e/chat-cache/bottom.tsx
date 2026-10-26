import { useContext } from 'react';
import { Host } from './host';

export default function Bottom({ scrollHandler }: { scrollHandler: () => void }) {
  return (
    <button className="latest" disabled={useContext(Host).busy} onClick={scrollHandler}>
      Latest
    </button>
  );
}
