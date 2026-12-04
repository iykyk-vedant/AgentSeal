import { AuthenticatedShell } from '../../../components/authenticated-shell';
import { WorkspaceClient } from './workspace-client';

export default async function WorkspacePage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <AuthenticatedShell><WorkspaceClient projectId={projectId} /></AuthenticatedShell>;
}
