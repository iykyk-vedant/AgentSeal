import { AuditCenter } from '../components/audit-center';
import { AuthenticatedShell } from '../components/authenticated-shell';

export default function AuditCenterPage() { return <AuthenticatedShell><AuditCenter approvalsOnly={false} /></AuthenticatedShell>; }
