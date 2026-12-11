import { createClient } from '@supabase/supabase-js';

export type Gift = {
  id: string;
  slug: string;
  recipient: string;
  message: string;
  sender?: string;
  photo?: string;
  createdAt: string;
};

const KEY = 'solenne.experiences.v1';
const url = import.meta.env.VITE_SUPABASE_URL;
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY;
export const remoteEnabled = Boolean(url && anon);
const supabase = remoteEnabled ? createClient(url!, anon!) : null;

export const readGifts = (): Gift[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
};

export const saveGift = (gift: Gift) => {
  const next = [gift, ...readGifts().filter(item => item.slug !== gift.slug)];
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Keep at least the newest experience if localStorage approaches browser quota.
    localStorage.setItem(KEY, JSON.stringify([gift]));
  }
  return gift;
};

export const getGift = (slug: string) => readGifts().find(x => x.slug === slug);

// Share URLs are bearer tokens. Keep them independent from recipient names and
// generate them with the browser's cryptographically secure random source.
export const slugify = (_name: string) => crypto.randomUUID();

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

async function ownerContext() {
  if (!supabase) throw new Error('Supabase is not configured.');
  let {
    data: { session },
    error,
  } = await supabase.auth.getSession();
  if (error) throw error;
  if (!session) {
    const result = await supabase.auth.signInAnonymously();
    if (result.error) throw result.error;
    session = result.data.session;
  }
  if (!session) {
    throw new Error('Could not start a private creator session. Enable anonymous sign-ins in Supabase Auth.');
  }
  let {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();
  if (userError) {
    // Recover cleanly if a stored anonymous session was invalidated or deleted server-side.
    const wasAnon = Boolean((session.user as typeof session.user & { is_anonymous?: boolean })?.is_anonymous);
    if (wasAnon) {
      await supabase.auth.signOut().catch(() => {});
      const refreshed = await supabase.auth.signInAnonymously();
      if (refreshed.error || !refreshed.data.session) throw userError;
      user = refreshed.data.session.user;
    } else {
      throw userError;
    }
  }
  const activeUser = user || session.user;
  return {
    id: activeUser.id,
    isAnonymous: Boolean((activeUser as typeof activeUser & { is_anonymous?: boolean }).is_anonymous),
  };
}

function reportSupabaseFailure(table: string, operation: string, userId: string, error: unknown): never {
  const detail = error as { code?: string; statusCode?: string; message?: string; details?: string; hint?: string };
  console.error('[Supabase] write failed', {
    table,
    operation,
    userId,
    code: detail?.code || detail?.statusCode,
    message: detail?.message || String(error),
    details: detail?.details,
    hint: detail?.hint,
  });
  throw new Error(`${operation} on ${table} failed: ${detail?.message || String(error)}`);
}

export async function createGift(gift: Gift) {
  if (!supabase) return saveGift(gift);
  const creator = await ownerContext();
  let photoUrl: string | undefined;

  if (gift.photo) {
    const blob = await (await fetch(gift.photo)).blob();
    const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
    const path = `${creator.id}/${gift.slug}.${ext}`;
    const { error: uploadError } = await supabase.storage
      .from('experience-photos')
      .upload(path, blob, { upsert: true, contentType: blob.type || 'image/webp' });
    if (uploadError) reportSupabaseFailure('storage.objects', 'UPSERT', creator.id, uploadError);
    photoUrl = supabase.storage.from('experience-photos').getPublicUrl(path).data.publicUrl;
  }

  const sender = gift.sender?.trim() || '';
  const payload = {
    slug: gift.slug,
    creator_id: creator.id,
    recipient_name: gift.recipient.trim(),
    message: gift.message.trim(),
    template_id: 'dust-portrait',
    theme: {
      accent: '#f6c453',
      sender,
    },
    uploaded_image_url: photoUrl,
    animation_config: {
      animation: 'living-portrait',
      flowers: 'symmetrical-bloom',
      sender,
    },
    is_public: true,
  };

  const { error } = await supabase.from('experiences').insert(payload);
  if (error) reportSupabaseFailure('public.experiences', 'INSERT', creator.id, error);
  return { ...gift, photo: photoUrl || gift.photo };
}

function fromRow(r: any): Gift {
  const theme = r.theme || {};
  const anim = r.animation_config || {};
  const sender =
    typeof theme.sender === 'string' && theme.sender.trim()
      ? theme.sender.trim()
      : typeof anim.sender === 'string' && anim.sender.trim()
        ? anim.sender.trim()
        : undefined;
  const message =
    typeof r.message === 'string' && r.message.trim()
      ? r.message.trim()
      : typeof theme.closing === 'string'
        ? theme.closing.trim()
        : '';

  return {
    id: r.id,
    slug: r.slug,
    recipient: r.recipient_name,
    message,
    sender,
    photo: r.uploaded_image_url,
    createdAt: r.created_at,
  };
}

const UUID_SLUG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function findGift(slug: string) {
  if (!slug) return undefined;
  if (!supabase) return getGift(slug);
  if (!UUID_SLUG_RE.test(slug)) return undefined;
  const { data, error } = await supabase.rpc('get_public_experience', { p_slug: slug });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return row ? fromRow(row) : undefined;
}

export async function listGifts() {
  if (!supabase) return readGifts();
  const {
    data: { session },
    error: sessionError,
  } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  if (!session) return [];
  const creator = await ownerContext();
  const { data, error } = await supabase
    .from('experiences')
    .select('*')
    .eq('creator_id', creator.id)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return (data || []).map(fromRow);
}
