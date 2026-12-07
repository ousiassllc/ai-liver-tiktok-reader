import { describe, it, expect, jest } from 'bun:test';
import {
  createTikTokServiceTestContext,
  TikTokLiveConnection
} from './tiktok-service-test-setup';

describe('TikTokService - lifecycle', () => {
  describe('disconnect', () => {
    it('should disconnect TikTok connection and clean up listeners', async () => {
      const { service } = createTikTokServiceTestContext();
      const mockConnection = {
        removeAllListeners: jest.fn(),
        disconnect: jest.fn().mockResolvedValue(undefined)
      };

      (service as any).connection = mockConnection;

      await service.disconnect();

      expect(mockConnection.removeAllListeners).toHaveBeenCalledTimes(1);
      expect(mockConnection.disconnect).toHaveBeenCalledTimes(1);
      expect((service as any).connection).toBeNull();
    });

    it('should handle disconnect when no connection exists', async () => {
      const { service } = createTikTokServiceTestContext();
      (service as any).connection = null;

      await expect(service.disconnect()).resolves.toBeUndefined();
    });

    it('should handle disconnect errors gracefully', async () => {
      const { service } = createTikTokServiceTestContext();
      const mockConnection = {
        removeAllListeners: jest.fn(),
        disconnect: jest.fn().mockRejectedValue(new Error('Disconnect failed'))
      };

      (service as any).connection = mockConnection;

      await expect(service.disconnect()).resolves.toBeUndefined();
    });
  });

  describe('Issue #2905: backend 保存用資格', () => {
    it('上流接続の前に資格を開始し、切断で破棄する。保存停止の通知は WS エラーとして送る', async () => {
      const { service, mockWs, mockBackendApi } = createTikTokServiceTestContext();
      const mockConnection = {
        on: jest.fn(),
        connect: jest.fn().mockResolvedValue(undefined),
        disconnect: jest.fn().mockResolvedValue(undefined),
        removeAllListeners: jest.fn(),
      };
      (TikTokLiveConnection as jest.Mock).mockImplementation(() => mockConnection);
      const renderToken = () => 'token-A';

      await service.connect('testuser', 'session-123', mockWs, renderToken);

      const [sessionId, token, onUnavailable] = mockBackendApi.startIngressCredential.mock.calls[0];
      expect(sessionId).toBe('session-123');
      expect(token).toBe(renderToken);
      expect(mockBackendApi.startIngressCredential.mock.invocationCallOrder[0])
        .toBeLessThan(mockConnection.connect.mock.invocationCallOrder[0]);
      onUnavailable();
      const sent = mockWs.send.mock.calls.map((c: string[]) => JSON.parse(c[0]));
      expect(sent).toContainEqual({ type: 'error', data: { code: 'BACKEND_SAVE_UNAVAILABLE', message: expect.any(String) } });

      await service.disconnect();
      expect(mockBackendApi.stopIngressCredential).toHaveBeenCalled();
    });

    it('資格の発行を待っている間に disconnect されたら、上流接続を作らず connect を取り消す', async () => {
      const { service, mockWs, mockBackendApi } = createTikTokServiceTestContext();
      let resolveStart!: () => void;
      mockBackendApi.startIngressCredential.mockReturnValueOnce(new Promise<void>((r) => (resolveStart = r)));
      (TikTokLiveConnection as jest.Mock).mockClear();

      const connecting = service.connect('testuser', 'session-123', mockWs, () => 'token-A');
      await new Promise((resolve) => setImmediate(resolve));
      await service.disconnect();
      expect(mockBackendApi.stopIngressCredential).toHaveBeenCalledTimes(1);
      resolveStart();

      await expect(connecting).rejects.toThrow('TikTok Live connection cancelled');
      expect(TikTokLiveConnection).not.toHaveBeenCalled();
      // 取り消された connect は、後から始まった接続の資格を触らない（disconnect が破棄済み）。
      expect(mockBackendApi.stopIngressCredential).toHaveBeenCalledTimes(1);
    });

    it('disconnect → 2 回目の connect の後で 1 回目の connect が遅れて終わっても、2 回目の資格を止めない', async () => {
      const { service, mockWs, mockBackendApi } = createTikTokServiceTestContext();
      let resolveFirstStart!: () => void;
      mockBackendApi.startIngressCredential.mockReturnValueOnce(new Promise<void>((r) => (resolveFirstStart = r)));
      (TikTokLiveConnection as jest.Mock).mockImplementation(() => ({
        on: jest.fn(),
        connect: jest.fn().mockResolvedValue(undefined),
        disconnect: jest.fn().mockResolvedValue(undefined),
        removeAllListeners: jest.fn(),
      }));

      const first = service.connect('testuser', 'session-123', mockWs, () => 'token-A');
      await new Promise((resolve) => setImmediate(resolve));
      await service.disconnect();
      await service.connect('testuser', 'session-123', mockWs, () => 'token-B');
      const stopsAfterSecondConnect = mockBackendApi.stopIngressCredential.mock.calls.length;
      resolveFirstStart();

      await expect(first).rejects.toThrow('TikTok Live connection cancelled');
      expect(mockBackendApi.stopIngressCredential).toHaveBeenCalledTimes(stopsAfterSecondConnect);
      expect(mockBackendApi.startIngressCredential).toHaveBeenCalledTimes(2);
    });

    it('connection の代入前に失敗しても、自分で開始した資格を破棄する', async () => {
      const { service, mockWs, mockBackendApi } = createTikTokServiceTestContext();
      (TikTokLiveConnection as jest.Mock).mockImplementation(() => {
        throw new Error('constructor failed');
      });

      await expect(service.connect('testuser', 'session-123', mockWs, () => 'token-A')).rejects.toThrow('constructor failed');
      expect(mockBackendApi.stopIngressCredential).toHaveBeenCalledTimes(1);
    });

    it('資格の開始自体が失敗したら、開始していない資格は破棄しない', async () => {
      const { service, mockWs, mockBackendApi } = createTikTokServiceTestContext();
      mockBackendApi.startIngressCredential.mockRejectedValueOnce(new Error('start failed'));

      await expect(service.connect('testuser', 'session-123', mockWs, () => 'token-A')).rejects.toThrow('start failed');
      expect(mockBackendApi.stopIngressCredential).not.toHaveBeenCalled();
    });

    it('refreshIngressCredential は backend の資格更新へ委ねる', async () => {
      const { service, mockBackendApi } = createTikTokServiceTestContext();
      mockBackendApi.refreshIngressCredential.mockResolvedValueOnce(true);

      expect(await service.refreshIngressCredential()).toBe(true);
    });

    it('上流接続に失敗したら資格を破棄する', async () => {
      const { service, mockWs, mockBackendApi } = createTikTokServiceTestContext();
      (TikTokLiveConnection as jest.Mock).mockImplementation(() => ({
        on: jest.fn(),
        connect: jest.fn().mockRejectedValue(new Error('Connection failed')),
        removeAllListeners: jest.fn(),
      }));

      await expect(service.connect('testuser', 'session-123', mockWs, () => 'token-A')).rejects.toThrow('Connection failed');
      expect(mockBackendApi.stopIngressCredential).toHaveBeenCalledTimes(1);
    });
  });

  describe('connect error handling', () => {
    it('should cleanup listeners when connection fails', async () => {
      const { service, mockWs } = createTikTokServiceTestContext();
      const mockConnection = {
        on: jest.fn(),
        connect: jest.fn().mockRejectedValue(new Error('Connection failed')),
        removeAllListeners: jest.fn()
      };

      (TikTokLiveConnection as jest.Mock).mockImplementation(() => mockConnection);

      await expect(service.connect('testuser', 'session-123', mockWs)).rejects.toThrow('Connection failed');

      expect(mockConnection.removeAllListeners).toHaveBeenCalledTimes(1);
      expect((service as any).connection).toBeNull();
    });

    it('disconnect後に遅れて成功したconnectを再切断する', async () => {
      const { service } = createTikTokServiceTestContext();
      let resolveConnect!: () => void;
      const mockConnection = {
        on: jest.fn(),
        connect: jest.fn(() => new Promise<void>((resolve) => { resolveConnect = resolve; })),
        disconnect: jest.fn().mockResolvedValue(undefined),
        removeAllListeners: jest.fn(),
      };
      (TikTokLiveConnection as jest.Mock).mockImplementation(() => mockConnection);

      const connecting = service.connect('testuser', 'session-123');
      await Promise.resolve();
      await service.disconnect();
      resolveConnect();

      await expect(connecting).rejects.toThrow('connection cancelled');
      expect(mockConnection.disconnect).toHaveBeenCalledTimes(2);
      expect((service as any).connection).toBeNull();
    });
  });
});
