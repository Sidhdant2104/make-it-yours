import { createServiceClient, corsHeaders, jsonResponse } from '../_shared/supabase.ts';
import { verifyGoogleSsvSignature, type VerifierKeyEntry } from '../_shared/rewardSecurity.ts';

const GOOGLE_KEYS_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
let cachedKeys: { fetchedAt: number; keys: VerifierKeyEntry[] } | null = null;

async function getGoogleVerifierKeys(): Promise<VerifierKeyEntry[]> {
  if (cachedKeys && Date.now() - cachedKeys.fetchedAt < 6 * 3600 * 1000) {
    return cachedKeys.keys;
  }
  const res = await fetch(GOOGLE_KEYS_URL);
  if (!res.ok) {
    throw new Error('Could not fetch Google SSV verifier keys.');
  }
  const body = (await res.json()) as { keys?: VerifierKeyEntry[] };
  const keys = Array.isArray(body.keys) ? body.keys : [];
  cachedKeys = { fetchedAt: Date.now(), keys };
  return keys;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(req) });
  }
  if (req.method !== 'GET') {
    return jsonResponse(req, 405, { error: 'Method not allowed.' });
  }

  try {
    const url = new URL(req.url);
    const keys = await getGoogleVerifierKeys();
    const verification = await verifyGoogleSsvSignature(url.search, keys);
    if (!verification.ok) {
      return jsonResponse(req, 403, { error: verification.reason });
    }

    const admin = createServiceClient();
    const { customData, transactionId, rewardItem, rewardAmount } = verification;

    // Idempotency check: duplicate Google SSV callbacks with the same transaction_id must not re-credit
    const { data: existingEvent } = await admin
      .from('reward_transactions')
      .select('id, status')
      .eq('provider_event_id', transactionId)
      .maybeSingle();

    if (existingEvent) {
      return jsonResponse(req, 200, { ok: true, idempotent: true });
    }

    const { data: tx, error: txError } = await admin
      .from('reward_transactions')
      .select('id, status, creator_id, experience_id, expires_at')
      .eq('transaction_nonce', customData.nonce)
      .eq('creator_id', customData.creatorId)
      .eq('experience_id', customData.experienceId)
      .maybeSingle();

    if (txError || !tx) {
      return jsonResponse(req, 404, { error: 'Reward transaction not found.' });
    }

    if (tx.status === 'verified' || tx.status === 'consumed') {
      return jsonResponse(req, 200, { ok: true, idempotent: true });
    }

    if (tx.status !== 'pending' || new Date(tx.expires_at).getTime() <= Date.now()) {
      return jsonResponse(req, 410, { error: 'Reward transaction expired.' });
    }

    const nowIso = new Date().toISOString();
    const { data: updatedTx, error: updateTxErr } = await admin
      .from('reward_transactions')
      .update({
        status: 'verified',
        provider_event_id: transactionId,
        reward_item: rewardItem,
        reward_amount: rewardAmount,
        verified_at: nowIso,
      })
      .eq('id', tx.id)
      .eq('status', 'pending')
      .select('id')
      .maybeSingle();

    if (updateTxErr || !updatedTx) {
      return jsonResponse(req, 409, { error: 'Reward transaction could not be verified.' });
    }

    await admin
      .from('experiences')
      .update({ status: 'reward_verified', reward_status: 'verified' })
      .eq('id', tx.experience_id)
      .eq('creator_id', tx.creator_id)
      .in('status', ['draft', 'pending_reward']);

    return jsonResponse(req, 200, { ok: true });
  } catch {
    return jsonResponse(req, 500, { error: 'Reward verification failed.' });
  }
});
