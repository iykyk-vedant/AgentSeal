import { AuthenticatedShell } from '../../components/authenticated-shell';
import { TreasuryHistory } from '../../components/treasury-history';

export default function AdminTreasuryPage() {
  return <AuthenticatedShell><TreasuryHistory /></AuthenticatedShell>;
}
