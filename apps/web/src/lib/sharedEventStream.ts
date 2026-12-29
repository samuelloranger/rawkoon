/**
 * One EventSource per URL per tab, closed while the tab is hidden: browsers
 * allow six HTTP/1.1 connections per origin, shared by every tab.
 */
type Subscriber = {
  onMessage: (data: string) => void;
  /** True while this subscriber is waiting on an event it cannot fetch later. */
  keepWhileHidden?: () => boolean;
};

type Stream = {
  source: EventSource | null;
  subscribers: Set<Subscriber>;
  /** The server's greeting, replayed to whoever joins an open connection. */
  hello: string | null;
};

const CLOSED = 2;
const streams = new Map<string, Stream>();

const isHidden = () => document.visibilityState === "hidden";

function disconnect(stream: Stream): void {
  stream.source?.close();
  stream.source = null;
  stream.hello = null;
}

/** Opens or closes the connection to match who is listening and who can see. */
function sync(stream: Stream, url: string): void {
  const wanted =
    stream.subscribers.size > 0 &&
    (!isHidden() || [...stream.subscribers].some((s) => s.keepWhileHidden?.()));
  if (!wanted) return disconnect(stream);
  // A refused stream (signed out) is retried on the next sync, not in a loop.
  if (stream.source && stream.source.readyState !== CLOSED) return;

  stream.hello = null;
  const source = new EventSource(url, { withCredentials: true });
  source.onmessage = (event) => {
    const data = event.data as string;
    if (data.includes('"connected":true')) stream.hello = data;
    for (const s of stream.subscribers) s.onMessage(data);
    if (isHidden()) sync(stream, url);
  };
  stream.source = source;
}

/** Call when a `keepWhileHidden` answer changes: no message or visibility change says so. */
export function resyncEventStreams(): void {
  for (const [url, stream] of streams) sync(stream, url);
}

export function subscribeEventStream(
  url: string,
  subscriber: Subscriber,
): () => void {
  if (typeof globalThis.EventSource === "undefined") return () => {};
  if (streams.size === 0) {
    document.addEventListener("visibilitychange", resyncEventStreams);
  }
  const stream = streams.get(url) ?? {
    source: null,
    subscribers: new Set<Subscriber>(),
    hello: null,
  };
  streams.set(url, stream);
  stream.subscribers.add(subscriber);
  const { hello } = stream;
  sync(stream, url);
  if (hello) {
    queueMicrotask(() => {
      if (stream.subscribers.has(subscriber)) subscriber.onMessage(hello);
    });
  }

  return () => {
    stream.subscribers.delete(subscriber);
    if (stream.subscribers.size > 0) return;
    disconnect(stream);
    streams.delete(url);
    if (streams.size === 0) {
      document.removeEventListener("visibilitychange", resyncEventStreams);
    }
  };
}
