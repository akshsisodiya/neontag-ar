import { SOCKET_CONNECTING, type SocketLike } from '../logic';

/**
 * The socket for Connection. React Native on Android cannot close a socket that is still connecting: close() does nothing
 * there, and the socket opens later and stays open although nobody uses it. A server that is waking up makes that
 * common. Such a socket is closed as soon as it opens.
 */
export function nativeSocket(url: string): SocketLike {
  const ws = new WebSocket(url);
  let closeOnOpen: (() => void) | null = null;
  const sock: SocketLike = {
    get readyState() {
      return ws.readyState;
    },
    send: (data) => ws.send(data),
    close: (code, reason) => {
      const close = (): void => ws.close(code, reason);
      if (ws.readyState === SOCKET_CONNECTING) closeOnOpen = close;
      close();
    },
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
  };
  // Connection clears its own handlers when it drops a socket; this one stays.
  ws.onopen = () => (closeOnOpen ? closeOnOpen() : sock.onopen?.());
  ws.onclose = (ev) => sock.onclose?.({ code: ev.code ?? 1006, reason: ev.reason ?? '' });
  ws.onmessage = (ev) => sock.onmessage?.({ data: ev.data });
  ws.onerror = () => sock.onerror?.();
  return sock;
}
