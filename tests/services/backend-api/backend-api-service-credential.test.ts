import { describe, it, expect, beforeEach, afterAll, mock, jest, spyOn } from 'bun:test';
import axios from 'axios';
import * as realLoggerNs from '../../../src/utils/logger';

/**
 * Issue #2905: 保存（gift / viewer-count / comment）はセッション専用資格を X-Ingress-Credential で送る。
 * 資格が無い・失効している保存は送らず、エラーログと保存停止の通知を残す（黙って失敗させない）。
 */
const realLogger = { ...realLoggerNs };
const loggerMock = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
mock.module('../../../src/utils/logger', () => ({ logger: loggerMock }));
afterAll(() => {
  mock.module('../../../src/utils/logger', () => realLogger);
  delete process.env.BACKEND_API_URL;
  delete process.env.BACKEND_INGRESS_TOKEN;
});

const { BackendApiService } = await import('../../../src/services/backend-api-service');
const post = spyOn(axios, 'post');

describe('BackendApiService - Issue #2905 セッション専用資格', () => {
  beforeEach(() => {
    process.env.BACKEND_API_URL = 'http://backend/api/v1';
    process.env.BACKEND_INGRESS_TOKEN = 'secret';
    post.mockReset();
    jest.clearAllMocks();
  });

  const sendAll = async (service: InstanceType<typeof BackendApiService>) => {
    await service.sendGift({ session_id: 'session-A' } as never);
    await service.sendViewerCount('session-A', 3);
    await service.sendComment('session-A', { platform: 'tiktok', text: 'hi' } as never);
  };

  it('資格が無い保存は送らず、エラーと保存停止の通知を残す', async () => {
    const service = new BackendApiService();
    const reportUnavailable = jest.fn();
    service.setIngressCredential({ current: () => null, reportUnavailable, reportRejected: jest.fn() });

    await sendAll(service);

    expect(post).not.toHaveBeenCalled();
    expect(reportUnavailable).toHaveBeenCalledTimes(3);
    // エラーは資格を失ったときの 1 回だけ。回復するまで続く送信では何も出さない。
    expect(loggerMock.error).toHaveBeenCalledTimes(1);
    expect(loggerMock.error).toHaveBeenCalledWith('backend 保存用の資格が無いため送信しません', expect.objectContaining({ kind: 'gift' }));
    expect(loggerMock.debug).not.toHaveBeenCalled();
  });

  it('資格を取り戻した後に再び失えば、もう一度エラーとして記録する', async () => {
    post.mockResolvedValue({});
    let credential: string | null = null;
    const service = new BackendApiService();
    service.setIngressCredential({ current: () => credential, reportUnavailable: jest.fn(), reportRejected: jest.fn() });

    await service.sendViewerCount('session-A', 1);
    credential = 'irc_A';
    await service.sendViewerCount('session-A', 2);
    credential = null;
    await service.sendViewerCount('session-A', 3);

    expect(loggerMock.error).toHaveBeenCalledTimes(2);
  });

  it('保存が 401 INVALID_INGRESS_CREDENTIAL なら資格へ拒否を知らせ、他の 401 では知らせない', async () => {
    const reportRejected = jest.fn();
    const service = new BackendApiService();
    service.setIngressCredential({ current: () => 'irc_A', reportUnavailable: jest.fn(), reportRejected });
    const rejected = (code: string) =>
      Object.assign(new Error('401'), { isAxiosError: true, response: { status: 401, data: { error: { code } } } });

    post.mockRejectedValue(rejected('INVALID_INGRESS_CREDENTIAL'));
    await sendAll(service);
    expect(reportRejected).toHaveBeenCalledTimes(3);

    reportRejected.mockClear();
    post.mockRejectedValue(rejected('UNAUTHORIZED'));
    await sendAll(service);
    post.mockRejectedValue(new Error('network'));
    await sendAll(service);
    expect(reportRejected).not.toHaveBeenCalled();
  });

  it('refreshIngressCredential は資格があれば新しい token で更新し、無ければ何もしない', async () => {
    const service = new BackendApiService();
    expect(await service.refreshIngressCredential()).toBe(false);

    let token = 'render-old';
    post.mockResolvedValueOnce({ data: { credential: 'irc_1', expires_in_seconds: 900, refresh_after_seconds: 450 } });
    await service.startIngressCredential('session-A', () => token, jest.fn());
    token = 'render-new';
    post.mockResolvedValueOnce({ data: { credential: 'irc_2', expires_in_seconds: 900, refresh_after_seconds: 450 } });

    expect(await service.refreshIngressCredential()).toBe(true);
    expect((post.mock.calls[1][2] as { headers: Record<string, string> }).headers.Authorization).toBe('Bearer render-new');
    service.stopIngressCredential();
  });

  it('資格を一度も持たない接続（共有シークレットだけ）も送らない', async () => {
    const service = new BackendApiService();

    await sendAll(service);

    expect(post).not.toHaveBeenCalled();
    expect(loggerMock.error).toHaveBeenCalledTimes(1);
    expect(loggerMock.debug).not.toHaveBeenCalled();
  });

  it('資格があれば共有シークレットと資格の両方を付けて送る', async () => {
    post.mockResolvedValue({});
    const service = new BackendApiService();
    service.setIngressCredential({ current: () => 'irc_A', reportUnavailable: jest.fn(), reportRejected: jest.fn() });

    await sendAll(service);

    expect(post).toHaveBeenCalledTimes(3);
    for (const call of post.mock.calls) {
      expect((call[2] as { headers: Record<string, string> }).headers).toEqual({
        'Content-Type': 'application/json',
        'X-Ingress-Token': 'secret',
        'X-Ingress-Credential': 'irc_A',
      });
    }
  });

  it('startIngressCredential は発行 API で資格を得て保存に使い、stop で破棄する', async () => {
    post.mockResolvedValueOnce({ data: { credential: 'irc_issued', expires_in_seconds: 900, refresh_after_seconds: 450 } });
    post.mockResolvedValue({});
    const service = new BackendApiService();

    await service.startIngressCredential('session-A', () => 'render-A', jest.fn());
    await service.sendViewerCount('session-A', 1);
    service.stopIngressCredential();
    await service.sendViewerCount('session-A', 2);

    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[0][0]).toBe('http://backend/api/v1/internal/tiktok-reader/session/session-A/credentials');
    expect((post.mock.calls[1][2] as { headers: Record<string, string> }).headers['X-Ingress-Credential']).toBe('irc_issued');
  });

  it('発行中に stopIngressCredential されたら、遅れて届いた資格では保存を送らない', async () => {
    let resolveIssue!: (value: unknown) => void;
    post.mockReturnValueOnce(new Promise((r) => (resolveIssue = r)) as never);
    const service = new BackendApiService();

    const starting = service.startIngressCredential('session-A', () => 'render-A', jest.fn());
    service.stopIngressCredential();
    resolveIssue({ data: { credential: 'irc_late', expires_in_seconds: 900, refresh_after_seconds: 450 } });
    await starting;
    await service.sendViewerCount('session-A', 1);

    expect(post).toHaveBeenCalledTimes(1);
  });

  it('render token が無い・backend 連携が無効なら発行しない', async () => {
    const service = new BackendApiService();
    await service.startIngressCredential('session-A', undefined, jest.fn());
    delete process.env.BACKEND_API_URL;
    await new BackendApiService().startIngressCredential('session-A', () => 'render-A', jest.fn());

    expect(post).not.toHaveBeenCalled();
  });
});
