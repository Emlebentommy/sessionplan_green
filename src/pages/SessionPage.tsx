import { useParams } from 'react-router-dom';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';

/**
 * `/s/:sessionId` – the planner of a stored session (full screen, login
 * required). Keyed by the id: another session is a fresh planner, and the
 * one left sends its pending edits on the way out.
 */
export default function SessionPage() {
  const { sessionId = '' } = useParams();
  return <WorkshopPlanner key={sessionId} source={{ kind: 'session', id: sessionId }} />;
}
