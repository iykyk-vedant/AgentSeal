import { ObserverDirectory } from '../components/observer-directory';
import { AuthenticatedShell } from '../components/authenticated-shell';

export default function ObserversPage() { return <AuthenticatedShell><ObserverDirectory /></AuthenticatedShell>; }
