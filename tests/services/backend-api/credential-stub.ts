import type { BackendApiService } from '../../../src/services/backend-api-service';

/** Issue #2905: 保存にはセッション専用資格が要るため、送信内容を検証するテストは固定の資格を持たせる。 */
export const TEST_CREDENTIAL = 'irc_test-credential';

export function withTestCredential(service: BackendApiService): BackendApiService {
  service.setIngressCredential({ current: () => TEST_CREDENTIAL, reportUnavailable: () => undefined, reportRejected: () => undefined });
  return service;
}
