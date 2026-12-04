/**
 * REST API & auto-reconnecting WebSocket client with heartbeat and HTTP fallback.
 */

export async function apiRequest(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  let response;
  try {
    response = await fetch(path, { ...options, headers, cache: 'no-store' });
  } catch {
    throw new Error('连不上电脑服务，请确认手机与电脑在同一局域网');
  }
  let data = {};
  try {
    data = await response.json();
  } catch {
    /* empty */
  }
  if (!response.ok) {
    throw new Error(data.detail || data.error || `请求失败 (${response.status})`);
  }
  return data;
}

export class RealtimeClient {
  constructor({ onState, onConnectionChange }) {
    this.onState = onState;
    this.onConnectionChange = onConnectionChange;
    this.ws = null;
    this.connected = false;
    this.retryDelay = 800;
    this.retryTimer = 0;
    this.pingTimer = 0;
    this.fallbackTimer = 0;
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    this.connect();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !this.connected) {
        this.retryDelay = 500;
        this.connect();
      } else if (!document.hidden && this.ws?.readyState === WebSocket.OPEN) {
        this.requestRefresh();
      }
    });
  }

  connect() {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    if (this.ws && (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)) {
      return;
    }

    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      this.connected = true;
      this.retryDelay = 800;
      clearInterval(this.fallbackTimer);
      this.onConnectionChange?.(true);
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN && !document.hidden) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 15000);
    };

    ws.onmessage = event => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'state' && msg.data) {
          this.onState?.(msg.data);
        }
      } catch {
        /* ignore malformed frame */
      }
    };

    ws.onclose = () => {
      this.connected = false;
      clearInterval(this.pingTimer);
      this.onConnectionChange?.(false);
      this._scheduleReconnect();
    };

    ws.onerror = () => {
      try { ws.close(); } catch { /* ignore */ }
    };
  }

  requestRefresh() {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'refresh' }));
    } else {
      apiRequest('/api/state?fresh=1')
        .then(state => this.onState?.(state))
        .catch(() => {});
    }
  }

  _scheduleReconnect() {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    const delay = this.retryDelay;
    this.retryDelay = Math.min(this.retryDelay * 1.6, 5000);
    this.retryTimer = setTimeout(() => this.connect(), delay);

    // Light HTTP fallback while WS is reconnecting
    clearInterval(this.fallbackTimer);
    this.fallbackTimer = setInterval(() => {
      if (document.hidden || this.connected) return;
      apiRequest('/api/state')
        .then(state => this.onState?.(state))
        .catch(() => {});
    }, 2600);
  }
}
