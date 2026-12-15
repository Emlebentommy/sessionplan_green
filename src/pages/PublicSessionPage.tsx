import { useParams } from 'react-router-dom';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';

/**
 * `/p/:token` – the public read link: the current state of a session, read
 * only, without login. Live Mode, day switching, print and export work;
 * logged-in people can save a copy.
 */
export default function PublicSessionPage() {
  const { token = '' } = useParams();
  return <WorkshopPlanner key={token} source={{ kind: 'public', token }} />;
}
