import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.100.0';

export function corsHeaders(req: Request): Record<string, string> {
  const allowedOrigin = Deno.env.get('ALLOWED_ORIGIN')?.trim();
  const reqOrigin = req.headers.get('origin') || '';
  const origin = allowedOrigin
    ? reqOrigin === allowedOrigin
      ? allowedOrigin
      : allowedOrigin
    : reqOrigin || '*';

  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Cache-Control': 'no-store',
  };
}

export function jsonResponse(req: Request, status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(req),
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export function createServiceClient() {
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) {
    throw new Error('Server configuration missing.');
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function requireAuthenticatedCreator(req: Request) {
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return { error: 'Authentication required.', status: 401 as const };
  }

  const admin = createServiceClient();
  const {
    data: { user },
    error,
  } = await admin.auth.getUser(token);
  if (error || !user) {
    return { error: 'Your session has expired. Please sign in again.', status: 401 as const };
  }

  const isAnonymous = Boolean((user as typeof user & { is_anonymous?: boolean }).is_anonymous);
  if (isAnonymous) {
    return { error: 'Please sign in with an email or Google account to create gifts.', status: 403 as const };
  }

  return { user, admin };
}

export async function enforceRateLimit(
  admin: ReturnType<typeof createServiceClient>,
  key: string,
  max: number,
  windowSeconds: number,
): Promise<boolean> {
  const { data, error } = await admin.rpc('check_and_increment_rate_limit', {
    p_key: key,
    p_max: max,
    p_window_seconds: windowSeconds,
  });
  if (error) return false;
  return Boolean(data);
}
