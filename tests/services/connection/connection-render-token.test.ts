import { describe, it, expect, afterAll, mock, jest } from 'bun:test';
import * as realLoggerNs from '../../../src/utils/logger';

/** Issue #2905: 同じ session の新しい render token で leader の保存用資格を更新する。 */
const realLogger = { ...realLoggerNs };
const loggerMock = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
mock.module('../../../src/utils/logger', () => ({ logger: loggerMock }));
afterAll(() => {
  mock.module('../../../src/utils/logger', () => realLogger);
});

const { applyRenderToken } = await import('../../../src/services/connection/connection-render-token');

const connectionWith = (refresh: jest.Mock, renderToken: string | null = 'token-1') =>
  ({ username: 'alice', renderToken, tiktokService: { refreshIngressCredential: refresh } }) as never as Parameters<typeof applyRenderToken>[0];

describe('applyRenderToken (Issue #2905)', () => {
  it('新しい token は保持値を置き換え、資格を更新する', () => {
    const refresh = jest.fn().mockResolvedValue(true);
    const connection = connectionWith(refresh);

    applyRenderToken(connection, 'token-2');

    expect(connection.renderToken).toBe('token-2');
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('同じ token・token なしは何もしない', () => {
    const refresh = jest.fn().mockResolvedValue(true);
    const connection = connectionWith(refresh);

    applyRenderToken(connection, 'token-1');
    applyRenderToken(connection, null);

    expect(connection.renderToken).toBe('token-1');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('更新の失敗はログに残し、token は出さない', async () => {
    const refresh = jest.fn().mockRejectedValue(new Error('boom'));

    applyRenderToken(connectionWith(refresh), 'token-secret');
    // microtask の段数に依存しないよう、イベントループを 1 周させてから確かめる。
    await new Promise((resolve) => setImmediate(resolve));

    expect(loggerMock.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(loggerMock.error.mock.calls)).not.toContain('token-secret');
  });
});
