import { createClient } from '@supabase/supabase-js';

export type GiftStatus = 'draft' | 'pending_reward' | 'reward_verified' | 'published' | 'revoked';
export type RewardStatus = 'none' | 'pending' | 'verified' | 'consumed' | 'failed';

export type Gift = {
  id: string;
  slug: string;
  recipient: string;
  message: string;
  sender?: string;
  photo?: string;
  storagePath?: string;
  status: GiftStatus;
  rewardStatus: RewardStatus;
  createdAt: string;
};

export type RewardSession = {
  transactionId: string;
  transactionNonce: string;
  adUnitPath: string;
  customData: string;
  expiresAt: string;
};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const remoteEnabled = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = remoteEnabled
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

export const UUID_ANY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class ApiError extends Error {
  code?: string;
  status?: number;
  constructor(message: string, options?: { code?: string; status?: number }) {
    super(message);
    this.code = options?.code;
    this.status = options?.status;
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for restricted clipboard contexts
    }
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function requireConfiguredClient() {
  if (!supabase || !supabaseUrl || !supabaseAnonKey) {
    throw new ApiError('Application service is not configured. Please contact support.', {
      code: 'CONFIG_MISSING',
    });
  }
  return { client: supabase, baseUrl: supabaseUrl, anonKey: supabaseAnonKey };
}

async function requireAuthenticatedToken() {
  const { client, baseUrl, anonKey } = requireConfiguredClient();
  const {
    data: { session },
    error,
  } = await client.auth.getSession();
  if (error || !session) {
    throw new ApiError('Please sign in to continue.', { status: 401 });
  }
  const {
    data: { user },
    error: userError,
  } = await client.auth.getUser();
  if (userError || !user) {
    await client.auth.signOut().catch(() => {});
    throw new ApiError('Your session has expired. Please sign in again.', { status: 401 });
  }
  const isAnon = Boolean((user as typeof user & { is_anonymous?: boolean }).is_anonymous);
  if (isAnon) {
    await client.auth.signOut().catch(() => {});
    throw new ApiError('Please sign in with an email or Google account.', { status: 403 });
  }
  return { client, baseUrl, anonKey, user, accessToken: session.access_token };
}

function sanitizeUserError(error: unknown, fallback: string): ApiError {
  if (error instanceof ApiError) return error;
  const rawMsg = typeof (error as { message?: unknown })?.message === 'string' ? (error as { message: string }).message : '';
  if (/quota|limit|maximum/i.test(rawMsg)) {
    return new ApiError(rawMsg);
  }
  if (/jwt|expired|not authenticated|session/i.test(rawMsg)) {
    return new ApiError('Your session has expired. Please sign in again.', { status: 401 });
  }
  return new ApiError(fallback);
}

async function invokeEdgeJson<T>(
  fnName: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; authRequired?: boolean; query?: string },
): Promise<T> {
  const { baseUrl, anonKey } = requireConfiguredClient();
  const headers: Record<string, string> = {
    apikey: anonKey,
  };
  if (options.authRequired !== false) {
    const auth = await requireAuthenticatedToken();
    headers.Authorization = `Bearer ${auth.accessToken}`;
  }
  if (options.body !== undefined && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }

  const qs = options.query ? `?${options.query}` : '';
  const response = await fetch(`${baseUrl}/functions/v1/${fnName}${qs}`, {
    method: options.method ?? 'POST',
    headers,
    body:
      options.body === undefined
        ? undefined
        : options.body instanceof FormData
          ? options.body
          : JSON.stringify(options.body),
  });

  const payload = (await response.json().catch(() => ({}))) as { error?: string; code?: string } & T;
  if (!response.ok) {
    throw new ApiError(payload.error || 'Request could not be completed. Please try again.', {
      code: payload.code,
      status: response.status,
    });
  }
  return payload;
}

function fromRow(r: Record<string, unknown>): Gift {
  const theme = (r.theme as Record<string, unknown> | null) || {};
  const anim = (r.animation_config as Record<string, unknown> | null) || {};
  const sender =
    typeof theme.sender === 'string' && theme.sender.trim()
      ? theme.sender.trim()
      : typeof anim.sender === 'string' && anim.sender.trim()
        ? anim.sender.trim()
        : undefined;
  const message = typeof r.message === 'string' ? r.message.trim() : '';

  return {
    id: String(r.id || ''),
    slug: String(r.slug || ''),
    recipient: String(r.recipient_name || ''),
    message,
    sender,
    storagePath: typeof r.storage_path === 'string' ? r.storage_path : undefined,
    status: (typeof r.status === 'string' ? r.status : 'draft') as GiftStatus,
    rewardStatus: (typeof r.reward_status === 'string' ? r.reward_status : 'none') as RewardStatus,
    createdAt: String(r.created_at || ''),
  };
}

export async function uploadValidatedPhoto(blob: Blob, filename: string): Promise<{ storagePath: string }> {
  const form = new FormData();
  form.append('file', blob, filename);
  return invokeEdgeJson<{ storagePath: string }>('upload-experience-photo', {
    method: 'POST',
    body: form,
    authRequired: true,
  });
}

export async function saveDraftGift(input: {
  id?: string;
  recipient: string;
  message: string;
  sender?: string;
  storagePath: string;
}): Promise<Gift> {
  const { client, user } = await requireAuthenticatedToken();
  const sender = input.sender?.trim() || '';
  const recipientName = input.recipient.trim();
  const message = input.message.trim();

  if (input.id && UUID_ANY_RE.test(input.id)) {
    const { data, error } = await client
      .from('experiences')
      .update({
        recipient_name: recipientName,
        message,
        storage_path: input.storagePath,
        theme: { accent: '#f6c453', sender },
        animation_config: { animation: 'living-portrait', flowers: 'symmetrical-bloom', sender },
        status: 'draft',
      })
      .eq('id', input.id)
      .eq('creator_id', user.id)
      .select('id, slug, recipient_name, message, theme, storage_path, status, reward_status, created_at')
      .single();

    if (error || !data) {
      throw sanitizeUserError(error, 'Could not update your gift draft. Please try again.');
    }
    return fromRow(data as Record<string, unknown>);
  }

  const draftSlug = crypto.randomUUID();
  const { data, error } = await client
    .from('experiences')
    .insert({
      slug: draftSlug,
      creator_id: user.id,
      recipient_name: recipientName,
      message,
      template_id: 'dust-portrait',
      theme: { accent: '#f6c453', sender },
      storage_path: input.storagePath,
      animation_config: { animation: 'living-portrait', flowers: 'symmetrical-bloom', sender },
      status: 'draft',
      reward_status: 'none',
      is_public: false,
    })
    .select('id, slug, recipient_name, message, theme, storage_path, status, reward_status, created_at')
    .single();

  if (error || !data) {
    throw sanitizeUserError(error, 'Could not save your gift draft. Please try again.');
  }
  return fromRow(data as Record<string, unknown>);
}

export async function createRewardSession(experienceId: string): Promise<RewardSession> {
  return invokeEdgeJson<RewardSession>('create-reward-session', {
    method: 'POST',
    body: { action: 'create', experienceId },
    authRequired: true,
  });
}

export async function checkRewardStatus(
  experienceId: string,
  transactionNonce: string,
): Promise<{ status: RewardStatus | 'expired'; verifiedAt?: string | null }> {
  return invokeEdgeJson<{ status: RewardStatus | 'expired'; verifiedAt?: string | null }>('create-reward-session', {
    method: 'POST',
    body: { action: 'status', experienceId, transactionNonce },
    authRequired: true,
  });
}

export async function publishVerifiedGift(experienceId: string, transactionNonce: string): Promise<{ slug: string }> {
  return invokeEdgeJson<{ slug: string }>('publish-gift', {
    method: 'POST',
    body: { experienceId, transactionNonce },
    authRequired: true,
  });
}

export async function findGift(slug: string): Promise<Gift | undefined> {
  if (!slug || !UUID_ANY_RE.test(slug)) return undefined;
  try {
    const res = await invokeEdgeJson<{ gift?: Gift }>('get-gift', {
      method: 'GET',
      authRequired: false,
      query: `slug=${encodeURIComponent(slug)}`,
    });
    return res.gift;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return undefined;
    throw sanitizeUserError(err, 'Could not load this gift experience.');
  }
}

export async function findCreatorGift(id: string): Promise<Gift | undefined> {
  if (!id || !UUID_ANY_RE.test(id)) return undefined;
  try {
    const res = await invokeEdgeJson<{ gift?: Gift }>('get-gift', {
      method: 'GET',
      authRequired: true,
      query: `id=${encodeURIComponent(id)}&preview=1`,
    });
    return res.gift;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return undefined;
    throw sanitizeUserError(err, 'Could not load your gift preview.');
  }
}

export async function listGifts(): Promise<Gift[]> {
  const { client, user } = await requireAuthenticatedToken();
  const { data, error } = await client
    .from('experiences')
    .select('id, slug, recipient_name, message, theme, storage_path, status, reward_status, created_at')
    .eq('creator_id', user.id)
    .order('created_at', { ascending: false });

  if (error) {
    throw sanitizeUserError(error, 'Could not load your gifts.');
  }
  return (data || []).map(row => fromRow(row as Record<string, unknown>));
}

export async function revokeGift(experienceId: string): Promise<void> {
  await invokeEdgeJson('manage-gift', {
    method: 'POST',
    body: { action: 'revoke', experienceId },
    authRequired: true,
  });
}

export async function deleteGift(experienceId: string): Promise<void> {
  await invokeEdgeJson('manage-gift', {
    method: 'POST',
    body: { action: 'delete', experienceId },
    authRequired: true,
  });
}
