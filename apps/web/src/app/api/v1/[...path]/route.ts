import { proxyToApi } from '@/lib/api-proxy';
import { getServerEnv } from '@/lib/server-env';

export const dynamic = 'force-dynamic';

function handler(request: Request): Promise<Response> {
  const env = getServerEnv();
  return proxyToApi(request, {
    apiBaseUrl: env.API_INTERNAL_URL,
    timeoutMs: env.API_PROXY_TIMEOUT_MS,
  });
}

export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
