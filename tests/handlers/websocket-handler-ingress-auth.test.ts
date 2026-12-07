import { describe, it, expect } from 'bun:test';
/**
 * Issue #2905 regression tests: backend 連携が有効なとき、render token の無い接続（共有シークレットだけ）が
 * session を指定して connect すると、保存用資格を発行できないため、上流接続・保存の前に
 * INGRESS_AUTH_REQUIRED（close 1008）で明示的に拒否する。session を指定しない単独利用と、
 * backend 連携が無効な構成は従来どおり受け付ける。
 */
import { createWebSocketHandlerTestContext } from './websocket-handler-test-setup';
import { UNRESTRICTED_SCOPE } from '../../src/routes/auth';

const connect = (sessionId?: string) =>
  JSON.stringify({ type: 'connect', liveUrl: 'https://www.tiktok.com/@streamer-a/live', sessionId });

describe('WebSocketHandler - Issue #2905 backend 保存には render token が必要', () => {
  it('共有シークレットだけの接続が session を指定すると INGRESS_AUTH_REQUIRED で拒否し addClient しない', async () => {
    const { handler, mockWs, mockConnectionManager } = createWebSocketHandlerTestContext(UNRESTRICTED_SCOPE, true);

    await handler.handleMessage(mockWs, connect('session-A'));

    expect(mockConnectionManager.addClient).not.toHaveBeenCalled();
    const sent = JSON.parse(mockWs.send.mock.calls[0][0]);
    expect(sent).toEqual({ type: 'error', data: { code: 'INGRESS_AUTH_REQUIRED', message: expect.any(String) } });
    expect(mockWs.close).toHaveBeenCalledWith(1008, 'ingress auth required');
  });

  it('session を指定しない単独利用は受け付ける（backend へは保存しない）', async () => {
    const { handler, mockWs, mockConnectionManager } = createWebSocketHandlerTestContext(UNRESTRICTED_SCOPE, true);

    await handler.handleMessage(mockWs, connect());

    expect(mockConnectionManager.addClient).toHaveBeenCalledWith('streamer-a', mockWs, undefined, null);
  });

  it('backend 連携が無効なら session 指定でも受け付ける', async () => {
    const { handler, mockWs, mockConnectionManager } = createWebSocketHandlerTestContext(UNRESTRICTED_SCOPE, false);

    await handler.handleMessage(mockWs, connect('session-A'));

    expect(mockConnectionManager.addClient).toHaveBeenCalledWith('streamer-a', mockWs, 'session-A', null);
  });

  it('render token で認証した接続は render token を addClient に渡す', async () => {
    const scope = { sessionId: 'session-A', username: 'streamer-a', renderToken: 'token-A' };
    const { handler, mockWs, mockConnectionManager } = createWebSocketHandlerTestContext(scope, true);

    await handler.handleMessage(mockWs, connect('session-A'));

    expect(mockConnectionManager.addClient).toHaveBeenCalledWith('streamer-a', mockWs, 'session-A', 'token-A');
  });
});
