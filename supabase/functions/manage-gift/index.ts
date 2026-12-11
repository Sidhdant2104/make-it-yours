import { corsPreflightResponse, jsonResponse, requireAuthenticatedCreator } from '../_shared/supabase.ts';
import { UUID_ANY_RE } from '../_shared/rewardSecurity.ts';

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

    const body = (await req.json().catch(() => null)) as {
      action?: 'revoke' | 'delete';
      experienceId?: string;
    } | null;

    const action = body?.action;
    const experienceId = body?.experienceId || '';
    if ((action !== 'revoke' && action !== 'delete') || !UUID_ANY_RE.test(experienceId)) {
      return respond(req, 400, { error: 'Invalid gift management request.' });
    }

    const { data: row, error: fetchErr } = await admin
      .from('experiences')
      .select('id, creator_id, status, storage_path')
      .eq('id', experienceId)
      .maybeSingle();

    if (fetchErr || !row) {
      return respond(req, 404, { error: 'Gift not found.' });
    }
    if (row.creator_id !== user.id) {
      return respond(req, 403, { error: 'You do not have permission to modify this gift.' });
    }

    if (action === 'revoke') {
      if (row.status !== 'published') {
        return respond(req, 409, { error: 'Only published gifts can be revoked.' });
      }
      const { error: revErr } = await admin
        .from('experiences')
        .update({
          status: 'revoked',
          is_public: false,
          revoked_at: new Date().toISOString(),
        })
        .eq('id', experienceId)
        .eq('creator_id', user.id);

      if (revErr) {
        return respond(req, 500, { error: 'Could not revoke this gift.' });
      }
      return respond(req, 200, { ok: true, status: 'revoked' });
    }

    // action === 'delete': purge private storage object and delete experience row
    if (row.storage_path) {
      await admin.storage.from('experience-photos').remove([row.storage_path]).catch(() => {});
    }
    const { error: delErr } = await admin
      .from('experiences')
      .delete()
      .eq('id', experienceId)
      .eq('creator_id', user.id);

    if (delErr) {
      return respond(req, 500, { error: 'Could not delete this gift.' });
    }

    return respond(req, 200, { ok: true, deleted: true });
  } catch {
    return respond(req, 500, { error: 'Gift management request failed.' });
  }
});
