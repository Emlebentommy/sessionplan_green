import { useParams } from 'react-router-dom';
import { AgendaView } from '@/modules/agenda/AgendaView';

/**
 * `/a/:token` – the Ablauf-Link: the current agenda of a session (blocks with
 * time, duration and category), read only, without login. Follows changes
 * and Live Mode; nothing else of the session is reachable through it.
 */
export default function AgendaSessionPage() {
  const { token = '' } = useParams();
  return <AgendaView key={token} token={token} />;
}
