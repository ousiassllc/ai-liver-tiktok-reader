import { logger } from '../../utils/logger';
import { hashForLog } from '../../utils/hash-for-log';
import { ConnectionInfo } from './connection-types';
import { ConnectionBroadcaster } from './connection-broadcaster';
import { LeaderWatcher } from './leader-watcher';
import { disconnectTikTokServiceIfActive } from './connection-lock-lifecycle';
import { reconnectingJson } from './connection-status-messages';

/** ロック喪失後の再選出タイマーを取り消す (Issue #3152)。 */
export function clearReelectTimer(connection: ConnectionInfo): void {
  if (connection.reelectTimer === undefined) return;
  clearTimeout(connection.reelectTimer);
  connection.reelectTimer = undefined;
}

export interface LockLossDeps {
  broadcaster: ConnectionBroadcaster;
  leaderWatcher: LeaderWatcher;
  /** 待機中に connection が差し替わっていないか (cleanup 済みでないか)。 */
  isCurrent: () => boolean;
  tryBecomeLeader: () => Promise<void>;
}

/**
 * 分散ロック喪失時の後始末。旧 leader としての配信を止めて TikTok を切断し、
 * client が残っていれば 3-5 秒後にリーダー再選出を試みる。再選出タイマーは
 * cleanupConnection / closeAll が clearReelectTimer で取り消す (Issue #3152)。
 */
export async function handleLockLoss(
  username: string,
  connection: ConnectionInfo,
  deps: LockLossDeps,
): Promise<void> {
  logger.warn(`ロック喪失: ${hashForLog(username)}`);

  // SDK切断の完了前でも旧leader由来eventを配信しない。
  connection.isLeader = false;
  connection.connecting = false;
  deps.broadcaster.flushPendingMessages(username);
  await disconnectTikTokServiceIfActive(connection);
  deps.broadcaster.broadcastToClients(username, reconnectingJson());

  if (connection.clients.size === 0) return;
  deps.leaderWatcher.start(username);
  clearReelectTimer(connection);
  connection.reelectTimer = setTimeout(() => {
    connection.reelectTimer = undefined;
    // 待機中に cleanup / 全 client 退出が起きていたら再選出しない。
    if (!deps.isCurrent() || connection.clients.size === 0) return;
    deps.tryBecomeLeader().catch((err) =>
      logger.error(`ロック喪失後のリーダー再選出エラー: ${hashForLog(username)}`, err),
    );
  }, 3000 + Math.random() * 2000);
}
