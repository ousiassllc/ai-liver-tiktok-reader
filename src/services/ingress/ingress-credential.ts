// Issue #2905: backend へ保存（gift / viewer-count / comment）するためのセッション専用資格。
//
// backend の共有シークレット（BACKEND_INGRESS_TOKEN）は全 session 共通なので、それだけでは保存できない。
// WebSocket 接続で受け取った配信の render token を backend に提示し、backend が配信の認可を確認して
// その session / 組織 / 配信ジョブに束縛した資格（15 分）を発行する。資格は接続（TikTokService）ごとに
// 持ち、refresh_after_seconds（7 分 30 秒）後に同じ API で更新する。更新でも render token を再検証するため、
// 配信が終わった・別ジョブに替わった資格は延長されない。失敗しても旧資格の期限は延ばさない。
//
// 資格・render token は Pub/Sub・WebSocket・ログに出さない。
import axios from 'axios';
import { logger } from '../../utils/logger';

export const INGRESS_TOKEN_HEADER = 'X-Ingress-Token';
export const INGRESS_CREDENTIAL_HEADER = 'X-Ingress-Credential';

/** 一時的な失敗（ネットワーク・5xx）の後に更新を再試行するまでの間隔。 */
export const INGRESS_CREDENTIAL_RETRY_MS = 30_000;
const REQUEST_TIMEOUT_MS = 5000;

/** 保存を止めたことを WebSocket クライアントへ知らせるエラーコード。 */
export const BACKEND_SAVE_UNAVAILABLE = 'BACKEND_SAVE_UNAVAILABLE';

/** 保存停止を知らせる WS エラー（spec api.md の data: { code, message } 形式。秘密を含めない）。 */
export const backendSaveUnavailableJson = (): string =>
  JSON.stringify({
    type: 'error',
    data: { code: BACKEND_SAVE_UNAVAILABLE, message: 'backend への保存を停止しています（配信の認証を確認できません）' },
  });

interface CredentialResponse {
  credential?: string;
  expires_in_seconds?: number;
  refresh_after_seconds?: number;
}

/** BackendApiService が保存時に参照する資格の取り出し口。 */
export interface IngressCredentialSource {
  /** 有効期限内の資格。無ければ null。 */
  current(): string | null;
  /** 保存できなかったことを通知する（同じ失効では 1 回だけ）。 */
  reportUnavailable(): void;
  /** 保存が資格の失効（401 INVALID_INGRESS_CREDENTIAL）で拒否されたことを知らせる。更新を 1 回だけ予約する。 */
  reportRejected(): void;
}

export interface IngressCredentialOptions {
  /** `BACKEND_API_URL`（`/api/v1` まで含む）。 */
  baseUrl: string;
  ingressToken: string;
  sessionId: string;
  /** 発行・更新に使う render token。同じ session の接続が持つ最新の値を返す。 */
  renderToken: () => string | null;
  /** 保存を止めたときの通知（非秘密の WS エラー送出に使う）。 */
  onUnavailable?: () => void;
  now?: () => number;
  /** タイマー（テストで差し替える）。戻り値は取り消し関数。 */
  schedule?: (callback: () => void, delayMs: number) => () => void;
}

const defaultSchedule = (callback: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(callback, delayMs);
  timer.unref?.();
  return () => clearTimeout(timer);
};

export class IngressCredential implements IngressCredentialSource {
  private credential: string | null = null;
  private expiresAt = 0;
  private cancelTimer: (() => void) | null = null;
  private inflight: Promise<boolean> | null = null;
  private stopped = false;
  private unavailableReported = false;
  /** 更新中に render token が替わったとき、終わった後に新しい token でもう 1 回更新する。 */
  private rerunRequested = false;
  /** 保存拒否による更新を最後に始めた時刻（連打防止）。 */
  private lastRejectedRefreshAt = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;
  private readonly schedule: (callback: () => void, delayMs: number) => () => void;

  constructor(private readonly options: IngressCredentialOptions) {
    this.now = options.now ?? Date.now;
    this.schedule = options.schedule ?? defaultSchedule;
  }

  current(): string | null {
    return this.credential !== null && this.now() < this.expiresAt ? this.credential : null;
  }

  reportUnavailable(): void {
    if (this.unavailableReported || this.stopped) return;
    this.unavailableReported = true;
    logger.error('backend 保存用の資格が無いため保存を停止しています', { session_id: this.options.sessionId });
    this.options.onUnavailable?.();
  }

  reportRejected(): void {
    if (this.stopped || this.now() - this.lastRejectedRefreshAt < INGRESS_CREDENTIAL_RETRY_MS) return;
    this.lastRejectedRefreshAt = this.now();
    void this.refresh();
  }

  /** 発行・更新する（同時呼び出しは 1 本にまとめる）。成功したら次の更新を予約する。 */
  refresh(): Promise<boolean> {
    if (!this.inflight) this.inflight = this.refreshUntilSettled();
    return this.inflight;
  }

  /**
   * render token が替わった（配信ジョブの交代など）ときの更新。4xx で更新を止めていても、新しい token で
   * 再発行を試みて復帰する。更新中なら、その完了後に新しい token でもう 1 回だけ更新する。
   */
  refreshWithLatestToken(): Promise<boolean> {
    if (this.inflight) this.rerunRequested = true;
    return this.refresh();
  }

  /** 更新を止めて資格を破棄する。接続の切断・差し替えで呼ぶ。 */
  stop(): void {
    this.stopped = true;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.credential = null;
  }

  private async refreshUntilSettled(): Promise<boolean> {
    try {
      let ok = await this.refreshOnce();
      while (this.rerunRequested && !this.stopped) {
        this.rerunRequested = false;
        ok = await this.refreshOnce();
      }
      return ok;
    } finally {
      // 再実行の要否の判定と同じ同期区間で inflight を外す。外す前に届いた新 token の要求を取りこぼさない。
      this.inflight = null;
    }
  }

  private async refreshOnce(): Promise<boolean> {
    const renderToken = this.options.renderToken();
    if (this.stopped) return false;
    if (!renderToken) {
      this.reportUnavailable();
      return false;
    }
    const url = `${this.options.baseUrl}/internal/tiktok-reader/session/${encodeURIComponent(this.options.sessionId)}/credentials`;
    try {
      const res = await axios.post<CredentialResponse>(url, null, {
        timeout: REQUEST_TIMEOUT_MS,
        headers: { [INGRESS_TOKEN_HEADER]: this.options.ingressToken, Authorization: `Bearer ${renderToken}` },
      });
      const { credential, expires_in_seconds: ttl, refresh_after_seconds: refreshAfter } = res.data ?? {};
      if (!credential || !ttl || !refreshAfter) throw new Error('invalid credential response');
      if (this.stopped) return false;
      this.credential = credential;
      this.expiresAt = this.now() + ttl * 1000;
      this.unavailableReported = false;
      this.reschedule(refreshAfter * 1000);
      return true;
    } catch (error) {
      if (this.stopped) return false;
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      logger.error('backend 保存用の資格の発行・更新に失敗', {
        session_id: this.options.sessionId,
        status,
        message: error instanceof Error ? error.message : String(error),
      });
      // 新しい render token での再実行が控えているなら、この（古い token の）失敗では資格を捨てず通知もしない。
      if (this.rerunRequested) return false;
      // 401 / 403 / 404 は配信の認可が通らない（終了・別ジョブ・不正）ので再試行しない。
      // 新しい render token が届けば refreshWithLatestToken で復帰する。
      const permanent = status !== undefined && status >= 400 && status < 500 && status !== 429;
      if (permanent) this.credential = null;
      else this.reschedule(INGRESS_CREDENTIAL_RETRY_MS);
      if (this.current() === null || permanent) this.reportUnavailable();
      return false;
    }
  }

  private reschedule(delayMs: number): void {
    this.cancelTimer?.();
    this.cancelTimer = this.schedule(() => {
      this.cancelTimer = null;
      void this.refresh();
    }, delayMs);
  }
}
