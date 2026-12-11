import {
  corsPreflightResponse,
  enforceRateLimit,
  jsonResponse,
  requireAuthenticatedCreator,
} from '../_shared/supabase.ts';
import { UUID_ANY_RE, validateDirectPublish, type GiftWorkflowStatus } from '../_shared/rewardSecurity.ts';

const ALLOWED_METHODS = 'POST, OPTIONS';

function respond(req: Request, status: number, body: Record<string, unknown>) {
  return jsonResponse(req, status, body, ALLOWED_METHODS);
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') {
    return corsPreflightResponse(req, ALLOWED_METHODS);
  }
  if (req.method !== 'POST') {
    return respond(req, 405, { error: 'Method not allowed.' });
  }

  try {
    const auth = await requireAuthenticatedCreator(req);
    if ('error' in auth) {
      return respond(req, auth.status, { error: auth.error });
    }
    const { user, admin } = auth;

    const allowed = await enforceRateLimit(admin, `publish:${user.id}`, 15, 3600);
    if (!allowed) {
      return respond(req, 429, { error: 'Publish rate limit reached. Please wait before publishing again.' });
    }

    const body = (await req.json().catch(() => null)) as {
      experienceId?: string;
    } | null;

    const experienceId = (body?.experienceId || '').trim();
    if (!UUID_ANY_RE.test(experienceId)) {
      return respond(req, 400, { error: 'Missing or invalid gift draft identifier.' });
    }

    const { data: exp, error: fetchErr } = await admin
      .from('experiences')
      .select('id, slug, creator_id, status, storage_path')
      .eq('id', experienceId)
      .maybeSingle();

    if (fetchErr || !exp) {
      return respond(req, 404, { error: 'Gift draft not found.' });
    }

    const check = validateDirectPublish({
      actorId: user.id,
      experienceCreatorId: exp.creator_id,
      experienceStatus: exp.status as GiftWorkflowStatus,
      storagePath: exp.storage_path,
    });
    if (!check.ok) {
      return respond(req, check.status, { error: check.reason });
    }

    if (check.alreadyPublished) {
      return respond(req, 200, { slug: exp.slug, idempotent: true });
    }

    const nowIso = new Date().toISOString();
    const shareSlug = crypto.randomUUID();
    const { data: published, error: pubErr } = await admin
      .from('experiences')
      .update({
        slug: shareSlug,
        status: 'published',
        is_public: true,
        published_at: nowIso,
      })
      .eq('id', exp.id)
      .eq('creator_id', user.id)
      .neq('status', 'published')
      .neq('status', 'revoked')
      .select('slug')
      .maybeSingle();

    if (pubErr) {
      return respond(req, 500, { error: 'Could not publish gift. Please try again.' });
    }

    if (!published) {
      const { data: latest, error: latestErr } = await admin
        .from('experiences')
        .select('id, slug, creator_id, status')
        .eq('id', experienceId)
        .maybeSingle();

      if (latestErr) {
        return respond(req, 500, { error: 'Could not publish gift. Please try again.' });
      }
      if (latest && latest.creator_id === user.id && latest.status === 'published') {
        return respond(req, 200, { slug: latest.slug, idempotent: true });
      }
      if (latest && latest.status === 'revoked') {
        return respond(req, 409, { error: 'Revoked gifts cannot be republished.' });
      }
      return respond(req, 409, { error: 'Could not publish this gift.' });
    }

    return respond(req, 200, { slug: published.slug });
  } catch {
    return respond(req, 500, { error: 'Could not publish gift. Please try again.' });
  }
});
