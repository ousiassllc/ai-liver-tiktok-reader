import { describe, it, expect, beforeEach, afterAll, mock, jest, spyOn } from 'bun:test';
import axios from 'axios';
import * as realLoggerNs from '../../../src/utils/logger';
import { createSetup, httpError, issued } from './ingress-credential-test-setup';

/**
 * Issue #2905: backend 保存用のセッション専用資格（15 分・7 分 30 秒で更新）の発行・失効・失敗時の扱い。
 * 時間は now / schedule を差し替えて進め、実時間の待ちは使わない。更新・token 切り替えは ingress-credential-refresh.test.ts。
 */
const realLogger = { ...realLoggerNs };
const loggerMock = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
mock.module('../../../src/utils/logger', () => ({ logger: loggerMock }));
afterAll(() => {
  mock.module('../../../src/utils/logger', () => realLogger);
});

// logger の mock を効かせるため import は mock.module の後に行う。
const { IngressCredential, INGRESS_CREDENTIAL_RETRY_MS, backendSaveUnavailableJson } = await import(
  '../../../src/services/ingress/ingress-credential'
);

const post = spyOn(axios, 'post');
const setup = createSetup(IngressCredential);

describe('IngressCredential (Issue #2905)', () => {
  beforeEach(() => {
    post.mockReset();
    jest.clearAllMocks();
  });

  it('共有シークレットと render token で発行し、refresh_after_seconds 後の更新を予約する', async () => {
    post.mockResolvedValueOnce(issued('irc_1'));
    const { credential, pending } = setup();

    expect(await credential.refresh()).toBe(true);

    expect(post).toHaveBeenCalledWith(
      'http://backend/api/v1/internal/tiktok-reader/session/session%2FA/credentials',
      null,
      expect.objectContaining({ headers: { 'X-Ingress-Token': 'secret', Authorization: 'Bearer render-A' } })
    );
    expect(credential.current()).toBe('irc_1');
    expect(pending().map((t) => t.delayMs)).toEqual([450_000]);
  });

  it('期限を過ぎた資格は返さない（資格だけでは延長しない）', async () => {
    post.mockResolvedValueOnce(issued('irc_1'));
    const { credential, advance } = setup();
    await credential.refresh();

    advance(900_000 - 1);
    expect(credential.current()).toBe('irc_1');
    advance(1);
    expect(credential.current()).toBeNull();
  });

  it('一時的な失敗は再試行し、旧資格の期限は延ばさない。期限後は保存停止を 1 回だけ通知する', async () => {
    post.mockResolvedValueOnce(issued('irc_1'));
    const { credential, advance, pending, fire, onUnavailable } = setup();
    await credential.refresh();

    post.mockRejectedValueOnce(httpError(503));
    advance(450_000);
    await fire();
    expect(credential.current()).toBe('irc_1');
    expect(onUnavailable).not.toHaveBeenCalled();
    expect(pending().map((t) => t.delayMs)).toEqual([INGRESS_CREDENTIAL_RETRY_MS]);

    post.mockRejectedValue(new Error('network down'));
    advance(450_000);
    await fire();
    expect(credential.current()).toBeNull();
    expect(onUnavailable).toHaveBeenCalledTimes(1);
    credential.reportUnavailable();
    expect(onUnavailable).toHaveBeenCalledTimes(1);

    // 復旧すれば通知状態はリセットされる。
    post.mockResolvedValueOnce(issued('irc_3'));
    await fire();
    expect(credential.current()).toBe('irc_3');
  });

  it('401（配信の終了・別ジョブ）は資格を破棄し、再試行せずに保存停止を通知する', async () => {
    post.mockResolvedValueOnce(issued('irc_1'));
    const { credential, advance, pending, fire, onUnavailable } = setup();
    await credential.refresh();

    post.mockRejectedValueOnce(httpError(401));
    advance(450_000);
    await fire();

    expect(credential.current()).toBeNull();
    expect(pending()).toHaveLength(0);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('同時の更新は 1 本にまとめる', async () => {
    post.mockResolvedValueOnce(issued('irc_1'));
    const { credential } = setup();

    const [a, b] = await Promise.all([credential.refresh(), credential.refresh()]);

    expect(a && b).toBe(true);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('stop 後は予約を取り消し、遅れて届いた応答も採用しない', async () => {
    let resolve!: (value: unknown) => void;
    post.mockReturnValueOnce(new Promise((r) => (resolve = r)) as never);
    const { credential, pending, onUnavailable } = setup();

    const refreshing = credential.refresh();
    credential.stop();
    resolve(issued('irc_late'));

    expect(await refreshing).toBe(false);
    expect(credential.current()).toBeNull();
    expect(pending()).toHaveLength(0);
    credential.reportUnavailable();
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('render token が無ければ発行せず保存停止を通知する', async () => {
    const { credential, onUnavailable } = setup(() => null);

    expect(await credential.refresh()).toBe(false);
    expect(post).not.toHaveBeenCalled();
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it('不完全な応答は失敗として扱う', async () => {
    post.mockResolvedValueOnce({ data: { credential: 'irc_1' } });
    const { credential } = setup();

    expect(await credential.refresh()).toBe(false);
    expect(credential.current()).toBeNull();
  });

  it('ログ・通知に render token と資格を含めない', async () => {
    post.mockResolvedValueOnce(issued('irc_secret')).mockRejectedValueOnce(httpError(401));
    const { credential, advance, fire } = setup(() => 'render-secret');
    await credential.refresh();
    advance(450_000);
    await fire();

    const logged = JSON.stringify(loggerMock.error.mock.calls) + backendSaveUnavailableJson();
    expect(logged).not.toContain('render-secret');
    expect(logged).not.toContain('irc_secret');
    expect(JSON.parse(backendSaveUnavailableJson()).data.code).toBe('BACKEND_SAVE_UNAVAILABLE');
  });
});
