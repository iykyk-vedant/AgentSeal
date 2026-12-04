import { forwardApi } from '../../../../lib/server-api';
export function GET(request: Request) { return forwardApi(request, '/v1/runner/status', 'GET'); }
