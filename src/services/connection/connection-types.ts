import { WebSocket } from 'ws';
import { TikTokService } from '../tiktok-service';
import { TikTokEventMessage } from '../pubsub-service';

/**
 * 1 つの TikTok ユーザー（配信）に対する接続状態。
 * ConnectionManager が username をキーに 1 件ずつ保持する。
 */
export interface ConnectionInfo {
  username: string;
  tiktokService: TikTokService | null;
  clients: Set<WebSocket>;
  isLeader: boolean;
  sessionId: string;
  /**
   * Issue #2905: backend 保存用資格の発行・更新に使う render token。同じ session の接続が持つ最新の値。
   * 共有シークレットだけの接続では null（backend へ保存しない）。Pub/Sub やログには出さない。
   */
  renderToken: string | null;
  unsubscribe?: () => void;
  connecting: boolean;
  cleanupPromise?: Promise<void>;
  /** Issue #3152: ロック喪失後のリーダー再選出タイマー。cleanup / closeAll で取り消す。 */
  reelectTimer?: ReturnType<typeof setTimeout>;
  pendingMessages: TikTokEventMessage[];
}
