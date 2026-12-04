import { AuthenticatedShell } from '../components/authenticated-shell';
import { resolveCliApiUrl } from '../../lib/cli-instructions';
import { ProjectsClient } from './projects-client';

export const dynamic = 'force-dynamic';

export default function ProjectsPage() {
  return <AuthenticatedShell><ProjectsClient apiUrl={resolveCliApiUrl()} /></AuthenticatedShell>;
}
