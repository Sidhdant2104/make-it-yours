import { corsHeaders, enforceRateLimit, jsonResponse, requireAuthenticatedCreator } from '../_shared/supabase.ts';
import { encodeCustomData, UUID_ANY_RE } from '../_shared/rewardSecurity.ts';

function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { error: 'Method not allowed.' });
  }

  try {
    const auth = await requireAuthenticatedCreator(req);
    if ('error' in auth) {
      return jsonResponse(req, auth.status, { error: auth.error });
    }
    const { user, admin } = auth;

    const body = (await req.json().catch(() => null)) as {
      action?: string;
      experienceId?: string;
      transactionNonce?: string;
    } | null;

    const action = body?.action || 'create';
    const experienceId = body?.experienceId || '';
    if (!UUID_ANY_RE.test(experienceId)) {
      return jsonResponse(req, 400, { error: 'Invalid gift draft identifier.' });
    }

    if (action === 'status') {
      const nonce = (body?.transactionNonce || '').trim();
      if (!nonce) {
        return jsonResponse(req, 400, { error: 'Missing reward transaction reference.' });
      }
      const { data: tx } = await admin
        .from('reward_transactions')
        .select('status, verified_at, expires_at')
        .eq('transaction_nonce', nonce)
        .eq('experience_id', experienceId)
        .eq('creator_id', user.id)
        .maybeSingle();

      if (!tx) {
        return jsonResponse(req, 404, { error: 'Reward session not found.' });
      }
      const expired = tx.status === 'pending' && new Date(tx.expires_at).getTime() <= Date.now();
      return jsonResponse(req, 200, {
        status: expired ? 'expired' : tx.status,
        verifiedAt: tx.verified_at,
      });
    }

    const allowed = await enforceRateLimit(admin, `reward-session:${user.id}`, 20, 3600);
    if (!allowed) {
      return jsonResponse(req, 429, { error: 'Too many reward attempts. Please wait before trying again.' });
    }

    const adUnitPath = Deno.env.get('GAM_REWARDED_AD_UNIT_PATH')?.trim() || '';
    if (!adUnitPath) {
      return jsonResponse(req, 503, {
        error: 'Rewarded advertisement provider is not configured on the server.',
        code: 'AD_PROVIDER_UNCONFIGURED',
      });
    }

    const { data: exp, error: expError } = await admin
      .from('experiences')
      .select('id, creator_id, status')
      .eq('id', experienceId)
      .maybeSingle();

    if (expError || !exp) {
      return jsonResponse(req, 404, { error: 'Gift draft was not found.' });
    }
    if (exp.creator_id !== user.id) {
      return jsonResponse(req, 403, { error: 'You do not have permission to unlock this gift.' });
    }
    if (exp.status === 'published') {
      return jsonResponse(req, 409, { error: 'This gift has already been published.' });
    }
    if (exp.status === 'revoked') {
      return jsonResponse(req, 409, { error: 'Revoked gifts cannot be published.' });
    }

    // Expire previous pending sessions for this draft
    await admin
      .from('reward_transactions')
      .update({ status: 'expired' })
      .eq('experience_id', experienceId)
      .eq('creator_id', user.id)
      .eq('status', 'pending');

    const transactionNonce = generateNonce();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

    const { data: tx, error: txError } = await admin
      .from('reward_transactions')
      .insert({
        transaction_nonce: transactionNonce,
        experience_id: experienceId,
        creator_id: user.id,
        ad_provider: 'google_ad_manager',
        status: 'pending',
        expires_at: expiresAt,
      })
      .select('id, transaction_nonce, expires_at')
      .single();

    if (txError || !tx) {
      return jsonResponse(req, 500, { error: 'Could not initialize reward verification session.' });
    }

    await admin
      .from('experiences')
      .update({ status: 'pending_reward', reward_status: 'pending' })
      .eq('id', experienceId)
      .eq('creator_id', user.id);

    const customData = encodeCustomData({
      nonce: transactionNonce,
      creatorId: user.id,
      experienceId,
    });

    return jsonResponse(req, 200, {
      transactionId: tx.id,
      transactionNonce: tx.transaction_nonce,
      adUnitPath,
      customData,
      expiresAt: tx.expires_at,
    });
  } catch {
    return jsonResponse(req, 500, { error: 'Could not start reward session.' });
  }
});
