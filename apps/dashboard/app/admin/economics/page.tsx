import { AdminEconomics } from '../../components/admin-economics';
import { AuthenticatedShell } from '../../components/authenticated-shell';

export default function AdminEconomicsPage() {
  return (
    <AuthenticatedShell>
      <AdminEconomics />
    </AuthenticatedShell>
  );
}
