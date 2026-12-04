import { AuditCenter } from '../components/audit-center';
import { AuthenticatedShell } from '../components/authenticated-shell';

export default function ApprovalsPage() { return <AuthenticatedShell><AuditCenter approvalsOnly /></AuthenticatedShell>; }
