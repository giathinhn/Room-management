import { io } from 'socket.io-client';

let socket = null;
let lastToken = null;

/**
 * Connect (or reconnect) the singleton Socket.IO client using the latest access token.
 * Connects to same-origin `/socket.io` so Vite dev proxy and Nginx proxy work automatically.
 *
 * @returns {import('socket.io-client').Socket | null}
 */
export function connectSocket() {
  const token = localStorage.getItem('accessToken');
  if (!token) {
    disconnectSocket();
    return null;
  }

  if (!socket) {
    lastToken = token;
    socket = io(undefined, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      autoConnect: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      auth: (cb) => {
        const currentToken = localStorage.getItem('accessToken');
        lastToken = currentToken;
        cb({ token: currentToken });
      },
    });
    return socket;
  }

  if (lastToken !== token) {
    lastToken = token;
    if (socket.connected || socket.active) {
      socket.disconnect();
    }
    socket.connect();
    return socket;
  }

  if (!socket.connected && !socket.active) {
    socket.connect();
  }

  return socket;
}

/**
 * Disconnect and dispose the singleton Socket.IO client.
 */
export function disconnectSocket() {
  if (!socket) {
    lastToken = null;
    return;
  }

  socket.removeAllListeners();
  socket.disconnect();
  socket = null;
  lastToken = null;
}

/**
 * Return the current Socket.IO client instance, or null if not initialized.
 *
 * @returns {import('socket.io-client').Socket | null}
 */
export function getSocket() {
  return socket;
}
