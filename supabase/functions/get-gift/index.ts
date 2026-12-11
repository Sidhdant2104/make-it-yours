import {
  corsPreflightResponse,
  createServiceClient,
  jsonResponse,
  requireAuthenticatedCreator,
} from '../_shared/supabase.ts';
import { UUID_ANY_RE } from '../_shared/rewardSecurity.ts';

const SIGNED_URL_TTL_SECONDS = 900; // 15 minutes
const ALLOWED_METHODS = 'GET, OPTIONS';

function respond(req: Request, status: number, body: Record<string, unknown>) {
  return jsonResponse(req, status, body, ALLOWED_METHODS);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') {
    return corsPreflightResponse(req, ALLOWED_METHODS);
  }
  if (req.method !== 'GET') {
    return respond(req, 405, { error: 'Method not allowed.' });
  }

  try {
    const url = new URL(req.url);
    const slug = (url.searchParams.get('slug') || '').trim();
    const id = (url.searchParams.get('id') || '').trim();
    const isPreview = url.searchParams.get('preview') === '1';

    const admin = createServiceClient();

    if (isPreview) {
      const auth = await requireAuthenticatedCreator(req);
      if ('error' in auth) {
        return respond(req, auth.status, { error: auth.error });
      }
      if (!UUID_ANY_RE.test(id)) {
        return respond(req, 400, { error: 'Invalid gift identifier.' });
      }
      const { data: row, error } = await admin
        .from('experiences')
        .select('id, slug, creator_id, recipient_name, message, theme, storage_path, uploaded_image_url, animation_config, status, created_at')
        .eq('id', id)
        .eq('creator_id', auth.user.id)
        .maybeSingle();

      if (error || !row) {
        return respond(req, 404, { error: 'Gift not found.' });
      }

      let photoUrl: string | undefined;
      if (row.storage_path) {
        const { data: signed } = await admin.storage
          .from('experience-photos')
          .createSignedUrl(row.storage_path, SIGNED_URL_TTL_SECONDS);
        photoUrl = signed?.signedUrl;
      }

      return respond(req, 200, {
        gift: {
          id: row.id,
          slug: row.slug,
          recipient: row.recipient_name,
          message: row.message,
          sender: row.theme?.sender || row.animation_config?.sender || undefined,
          photo: photoUrl,
          status: row.status,
          createdAt: row.created_at,
        },
      });
    }

    if (!UUID_ANY_RE.test(slug)) {
      return respond(req, 404, { error: 'Gift not found.' });
    }

    const { data, error } = await admin.rpc('get_public_experience', { p_slug: slug });
    if (error) {
      return respond(req, 500, { error: 'Could not load this gift.' });
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return respond(req, 404, { error: 'Gift not found.' });
    }

    let photoUrl: string | undefined;
    const storagePath =
      typeof row.storage_path === 'string' && row.storage_path
        ? row.storage_path
        : typeof row.uploaded_image_url === 'string' && row.uploaded_image_url.includes('/experience-photos/')
          ? row.uploaded_image_url.split('/experience-photos/')[1]
          : undefined;

    if (storagePath) {
      const { data: signed } = await admin.storage
        .from('experience-photos')
        .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);
      photoUrl = signed?.signedUrl;
    }

    return respond(req, 200, {
      gift: {
        id: row.id,
        slug: row.slug,
        recipient: row.recipient_name,
        message: row.message,
        sender: row.theme?.sender || row.animation_config?.sender || undefined,
        photo: photoUrl,
        status: 'published',
        createdAt: row.created_at,
      },
    });
  } catch {
    return respond(req, 500, { error: 'Could not load this gift.' });
  }
});
