import { jest } from 'bun:test';
import type { IngressCredential as IngressCredentialType, IngressCredentialOptions } from '../../../src/services/ingress/ingress-credential';

/**
 * Issue #2905: IngressCredential のテスト共通部品。時間とタイマーを差し替えて進め、実時間の待ちは使わない。
 *
 * logger の mock を効かせるため、IngressCredential は各テストファイルが mock.module の後に動的 import して渡す。
 */
export const issued = (credential: string) => ({
  data: { credential, expires_in_seconds: 900, refresh_after_seconds: 450 },
});
export const httpError = (status: number) =>
  Object.assign(new Error(`status ${status}`), { isAxiosError: true, response: { status } });

type IngressCredentialClass = new (options: IngressCredentialOptions) => IngressCredentialType;

export function createSetup(IngressCredential: IngressCredentialClass) {
  return function setup(renderToken: () => string | null = () => 'render-A') {
    let now = 1_000_000;
    const timers: Array<{ callback: () => void; delayMs: number; cancelled: boolean }> = [];
    const onUnavailable = jest.fn();
    const credential = new IngressCredential({
      baseUrl: 'http://backend/api/v1',
      ingressToken: 'secret',
      sessionId: 'session/A',
      renderToken,
      onUnavailable,
      now: () => now,
      schedule: (callback, delayMs) => {
        const timer = { callback, delayMs, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
    });
    const advance = (ms: number) => {
      now += ms;
    };
    const pending = () => timers.filter((t) => !t.cancelled);
    /** 最後に予約されたタイマーを実行し、更新の完了を待つ。 */
    const fire = async () => {
      const timer = pending().at(-1)!;
      timer.cancelled = true;
      timer.callback();
      await credential.refresh();
    };
    return { credential, onUnavailable, advance, pending, fire };
  };
}
