import { describe, it, expect, beforeEach, afterAll, mock, jest, spyOn } from 'bun:test';
import axios from 'axios';
import * as realLoggerNs from '../../../src/utils/logger';
import { createSetup, httpError, issued } from './ingress-credential-test-setup';

/**
 * Issue #2905: セッション専用資格の更新・render token の切り替え・再実行・保存拒否による再更新。
 * 時間は now / schedule を差し替えて進め、実時間の待ちは使わない。
 */
const realLogger = { ...realLoggerNs };
const loggerMock = { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };
mock.module('../../../src/utils/logger', () => ({ logger: loggerMock }));
afterAll(() => {
  mock.module('../../../src/utils/logger', () => realLogger);
});

// logger の mock を効かせるため import は mock.module の後に行う。
const { IngressCredential, INGRESS_CREDENTIAL_RETRY_MS } = await import(
  '../../../src/services/ingress/ingress-credential'
);

const post = spyOn(axios, 'post');
const setup = createSetup(IngressCredential);

describe('IngressCredential 更新と token 切り替え (Issue #2905)', () => {
  beforeEach(() => {
    post.mockReset();
    jest.clearAllMocks();
  });

  it('更新は最新の render token で再発行し、資格を置き換える', async () => {
    let token = 'render-A';
    post.mockResolvedValueOnce(issued('irc_1')).mockResolvedValueOnce(issued('irc_2'));
    const { credential, advance, fire } = setup(() => token);
    await credential.refresh();

    token = 'render-A2';
    advance(450_000);
    await fire();

    expect(post.mock.calls[1][2]).toEqual(expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer render-A2' }) }));
    expect(credential.current()).toBe('irc_2');
  });

  it('4xx で止まった後でも、新しい render token が届けば更新で復帰する（job 交代）', async () => {
    let token = 'render-old';
    post.mockResolvedValueOnce(issued('irc_1'));
    const { credential, advance, fire, pending } = setup(() => token);
    await credential.refresh();

    post.mockRejectedValueOnce(httpError(401));
    advance(450_000);
    await fire();
    expect(credential.current()).toBeNull();
    expect(pending()).toHaveLength(0);

    token = 'render-new';
    post.mockResolvedValueOnce(issued('irc_new'));
    expect(await credential.refreshWithLatestToken()).toBe(true);

    expect(post.mock.calls.at(-1)![2]).toEqual(expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer render-new' }) }));
    expect(credential.current()).toBe('irc_new');
    expect(pending().map((t) => t.delayMs)).toEqual([450_000]);
  });

  it('更新中に render token が替わったら、完了後に新しい token でもう 1 回だけ更新する', async () => {
    let token = 'render-old';
    let resolveFirst!: (value: unknown) => void;
    post.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)) as never);
    post.mockResolvedValueOnce(issued('irc_new'));
    const { credential } = setup(() => token);

    const first = credential.refresh();
    token = 'render-new';
    const second = credential.refreshWithLatestToken();
    resolveFirst(issued('irc_old'));

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls[1][2]).toEqual(expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer render-new' }) }));
    expect(credential.current()).toBe('irc_new');
  });

  it('古い token の更新が 401 でも、新しい token の再実行が成功すれば資格を保ち、保存停止を通知しない', async () => {
    let token = 'render-old';
    post.mockResolvedValueOnce(issued('irc_1'));
    const { credential, onUnavailable } = setup(() => token);
    await credential.refresh();

    let rejectOld!: (error: unknown) => void;
    post.mockReturnValueOnce(new Promise((_, reject) => (rejectOld = reject)) as never);
    post.mockResolvedValueOnce(issued('irc_new'));
    const first = credential.refresh();
    token = 'render-new';
    const second = credential.refreshWithLatestToken();
    rejectOld(httpError(401));

    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(credential.current()).toBe('irc_new');
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it('更新の完了と前後するどの時点で token が替わっても、新しい token での更新を取りこぼさない', async () => {
    // 更新の終わり際（再実行の要否を判定した後、inflight を外す前）に届いた要求が捨てられていた回帰。
    // 終わり際の時点は microtask の段数で決まるため、要求のタイミングを 0〜10 段ずらして総当たりする。
    for (let delay = 0; delay <= 10; delay++) {
      post.mockReset();
      let token = 'render-old';
      let resolveOld!: (value: unknown) => void;
      post.mockReturnValueOnce(new Promise((r) => (resolveOld = r)) as never);
      post.mockResolvedValue(issued('irc_new'));
      const { credential } = setup(() => token);

      const first = credential.refresh();
      resolveOld(issued('irc_old'));
      for (let i = 0; i < delay; i++) await Promise.resolve();
      token = 'render-new';
      await credential.refreshWithLatestToken();
      await first;

      expect({ delay, current: credential.current() }).toEqual({ delay, current: 'irc_new' });
      credential.stop();
    }
  });

  it('保存の 401 は更新を 1 回だけ起こし、30 秒以内の連続した拒否では再更新しない', async () => {
    post.mockResolvedValue(issued('irc_x'));
    const { credential, advance } = setup();
    await credential.refresh();
    post.mockClear();

    credential.reportRejected();
    credential.reportRejected();
    await credential.refresh();
    expect(post).toHaveBeenCalledTimes(1);

    advance(INGRESS_CREDENTIAL_RETRY_MS);
    credential.reportRejected();
    await credential.refresh();
    expect(post).toHaveBeenCalledTimes(2);

    credential.stop();
    advance(INGRESS_CREDENTIAL_RETRY_MS);
    credential.reportRejected();
    expect(post).toHaveBeenCalledTimes(2);
  });
});
