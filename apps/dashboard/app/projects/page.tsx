import { AuthenticatedShell } from '../components/authenticated-shell';
import { ProjectsClient } from './projects-client';

export default function ProjectsPage() {
  return <AuthenticatedShell><ProjectsClient/></AuthenticatedShell>;
}
