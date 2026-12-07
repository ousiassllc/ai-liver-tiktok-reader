import { logger } from '../../utils/logger';
import { hashForLog } from '../../utils/hash-for-log';
import { ConnectionInfo } from './connection-types';

/**
 * Issue #2905: 同じ session に加わった client の render token を接続へ反映する。
 *
 * render token は配信ジョブごとに替わる（再開・ジョブ交代）。新しい token が届いたら保持値を置き換え、
 * leader の保存用資格をその token で更新する（4xx で更新を止めていても復帰する。更新中なら完了後にもう 1 回）。
 * token の無い client（共有シークレット）は保持値を消さない。別 session の相乗りは addClient が先に拒否している。
 */
export function applyRenderToken(connection: ConnectionInfo, renderToken: string | null): void {
  if (!renderToken || renderToken === connection.renderToken) return;
  connection.renderToken = renderToken;
  connection.tiktokService?.refreshIngressCredential().catch((error) =>
    logger.error(`保存用資格の更新エラー: ${hashForLog(connection.username)}`, error),
  );
}
