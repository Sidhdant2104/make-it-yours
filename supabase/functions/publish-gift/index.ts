import { corsHeaders, enforceRateLimit, jsonResponse, requireAuthenticatedCreator } from '../_shared/supabase.ts';
import { UUID_ANY_RE, validatePublishTransition, type GiftWorkflowStatus, type RewardTxStatus } from '../_shared/rewardSecurity.ts';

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

    const allowed = await enforceRateLimit(admin, `publish:${user.id}`, 15, 3600);
    if (!allowed) {
      return jsonResponse(req, 429, { error: 'Publish rate limit reached. Please wait before publishing again.' });
    }

    const body = (await req.json().catch(() => null)) as {
      experienceId?: string;
      transactionNonce?: string;
    } | null;

    const experienceId = body?.experienceId || '';
    const transactionNonce = (body?.transactionNonce || '').trim();
    if (!UUID_ANY_RE.test(experienceId) || !transactionNonce) {
      return jsonResponse(req, 400, { error: 'Missing required draft or reward reference.' });
    }

    const { data: exp } = await admin
      .from('experiences')
      .select('id, slug, creator_id, status, storage_path')
      .eq('id', experienceId)
      .maybeSingle();

    if (!exp) {
      return jsonResponse(req, 404, { error: 'Gift draft not found.' });
    }

    const { data: tx } = await admin
      .from('reward_transactions')
      .select('id, creator_id, experience_id, status, expires_at')
      .eq('transaction_nonce', transactionNonce)
      .maybeSingle();

    if (!tx) {
      return jsonResponse(req, 404, { error: 'Reward transaction not found.' });
    }

    // Idempotent check if this exact consumed nonce already published this gift
    if (exp.status === 'published' && tx.status === 'consumed' && tx.experience_id === exp.id && tx.creator_id === user.id) {
      return jsonResponse(req, 200, { slug: exp.slug, idempotent: true });
    }

    const check = validatePublishTransition({
      actorId: user.id,
      experienceCreatorId: exp.creator_id,
      experienceStatus: exp.status as GiftWorkflowStatus,
      txCreatorId: tx.creator_id,
      txExperienceId: tx.experience_id,
      experienceId: exp.id,
      txStatus: tx.status as RewardTxStatus,
      txExpiresAtMs: new Date(tx.expires_at).getTime(),
    });
    if (!check.ok) {
      return jsonResponse(req, check.status, { error: check.reason });
    }

    if (!exp.storage_path) {
      return jsonResponse(req, 400, { error: 'A validated photograph is required before publishing.' });
    }

    const nowIso = new Date().toISOString();
    // Consume the reward transaction atomically (prevents replay / reuse)
    const { data: consumedTx, error: consumeErr } = await admin
      .from('reward_transactions')
      .update({ status: 'consumed', consumed_at: nowIso })
      .eq('id', tx.id)
      .eq('status', 'verified')
      .select('id')
      .maybeSingle();

    if (consumeErr || !consumedTx) {
      return jsonResponse(req, 409, { error: 'Reward transaction has already been consumed.' });
    }

    const shareSlug = crypto.randomUUID();
    const { data: published, error: pubErr } = await admin
      .from('experiences')
      .update({
        slug: shareSlug,
        status: 'published',
        reward_status: 'consumed',
        is_public: true,
        published_at: nowIso,
      })
      .eq('id', exp.id)
      .eq('creator_id', user.id)
      .neq('status', 'published')
      .select('slug')
      .maybeSingle();

    if (pubErr || !published) {
      return jsonResponse(req, 409, { error: 'Could not publish this gift.' });
    }

    return jsonResponse(req, 200, { slug: published.slug });
  } catch {
    return jsonResponse(req, 500, { error: 'Could not publish gift. Please try again.' });
  }
});
