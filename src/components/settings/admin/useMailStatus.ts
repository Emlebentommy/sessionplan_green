import * as adminApi from '@/lib/api/admin';
import { useAdminData } from './useAdminData';

/**
 * Whether invitations and password links can be sent by e-mail right now
 * (`GET /api/admin/mail`: ready and links available). A load error (or an
 * older server without the endpoint) counts as "not ready", so the tabs keep
 * their copy-only behaviour.
 */
export function useMailStatus() {
  const { data, status, reload } = useAdminData((signal) => adminApi.getMailSettings({ signal }));
  const ready = status === 'ready' && data?.status.ready === true;
  return {
    canSendLinks: ready && data?.status.linksAvailable === true,
    loading: status === 'loading',
    reload,
  };
}
