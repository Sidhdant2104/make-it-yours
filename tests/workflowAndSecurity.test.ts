import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeCustomData,
  validatePublishTransition,
  verifyGoogleSsvSignature,
  type VerifierKeyEntry,
} from '../supabase/functions/_shared/rewardSecurity.ts';

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function spkiToPem(spki: ArrayBuffer): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(spki)));
  const lines = b64.match(/.{1,64}/g)?.join('\n') || b64;
  return `-----BEGIN PUBLIC KEY-----\n${lines}\n-----END PUBLIC KEY-----`;
}

function p1363ToDer(raw: Uint8Array): Uint8Array {
  const encodeInt = (slice: Uint8Array) => {
    let start = 0;
    while (start < slice.length - 1 && slice[start] === 0) start++;
    let trimmed = slice.subarray(start);
    if (trimmed[0] & 0x80) {
      const padded = new Uint8Array(trimmed.length + 1);
      padded[0] = 0;
      padded.set(trimmed, 1);
      trimmed = padded;
    }
    const out = new Uint8Array(2 + trimmed.length);
    out[0] = 0x02;
    out[1] = trimmed.length;
    out.set(trimmed, 2);
    return out;
  };
  const r = encodeInt(raw.subarray(0, 32));
  const s = encodeInt(raw.subarray(32, 64));
  const seq = new Uint8Array(2 + r.length + s.length);
  seq[0] = 0x30;
  seq[1] = r.length + s.length;
  seq.set(r, 2);
  seq.set(s, 2 + r.length);
  return seq;
}

test('reward verification rejects unverified, expired, consumed, or cross-user publish attempts', () => {
  const creatorA = '11111111-1111-4111-8111-111111111111';
  const creatorB = '22222222-2222-4222-8222-222222222222';
  const expId = '33333333-3333-4333-8333-333333333333';
  const otherExpId = '44444444-4444-4444-8444-444444444444';
  const now = 1_700_000_000_000;

  // Fake frontend callback while tx is still pending -> rejected 402
  const pending = validatePublishTransition({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'pending_reward',
    txCreatorId: creatorA,
    txExperienceId: expId,
    experienceId: expId,
    txStatus: 'pending',
    txExpiresAtMs: now + 60_000,
    nowMs: now,
  });
  assert.equal(pending.ok, false);
  if (!pending.ok) assert.equal(pending.status, 402);

  // Cross-user attempt -> rejected 403
  const crossUser = validatePublishTransition({
    actorId: creatorB,
    experienceCreatorId: creatorA,
    experienceStatus: 'reward_verified',
    txCreatorId: creatorA,
    txExperienceId: expId,
    experienceId: expId,
    txStatus: 'verified',
    txExpiresAtMs: now + 60_000,
    nowMs: now,
  });
  assert.equal(crossUser.ok, false);
  if (!crossUser.ok) assert.equal(crossUser.status, 403);

  // Reusing a consumed transaction -> rejected 409
  const reused = validatePublishTransition({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'draft',
    txCreatorId: creatorA,
    txExperienceId: expId,
    experienceId: expId,
    txStatus: 'consumed',
    txExpiresAtMs: now + 60_000,
    nowMs: now,
  });
  assert.equal(reused.ok, false);
  if (!reused.ok) assert.equal(reused.status, 409);

  // Duplicate publication on already published gift -> rejected 409
  const dup = validatePublishTransition({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'published',
    txCreatorId: creatorA,
    txExperienceId: expId,
    experienceId: expId,
    txStatus: 'verified',
    txExpiresAtMs: now + 60_000,
    nowMs: now,
  });
  assert.equal(dup.ok, false);
  if (!dup.ok) assert.equal(dup.status, 409);

  // Mismatched draft ID -> rejected 400
  const mismatch = validatePublishTransition({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'reward_verified',
    txCreatorId: creatorA,
    txExperienceId: otherExpId,
    experienceId: expId,
    txStatus: 'verified',
    txExpiresAtMs: now + 60_000,
    nowMs: now,
  });
  assert.equal(mismatch.ok, false);

  // Expired reward -> rejected 410
  const expired = validatePublishTransition({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'reward_verified',
    txCreatorId: creatorA,
    txExperienceId: expId,
    experienceId: expId,
    txStatus: 'verified',
    txExpiresAtMs: now - 1000,
    nowMs: now,
  });
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.equal(expired.status, 410);

  // Valid verified reward -> allowed
  const valid = validatePublishTransition({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'reward_verified',
    txCreatorId: creatorA,
    txExperienceId: expId,
    experienceId: expId,
    txStatus: 'verified',
    txExpiresAtMs: now + 60_000,
    nowMs: now,
  });
  assert.equal(valid.ok, true);
});

test('verifies Google SSV ECDSA-SHA256 signatures and rejects tampered payloads', async () => {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const keys: VerifierKeyEntry[] = [{ keyId: 123456, pem: spkiToPem(spki) }];

  const creatorId = '11111111-1111-4111-8111-111111111111';
  const experienceId = '33333333-3333-4333-8333-333333333333';
  const nonce = '0123456789abcdef0123456789abcdef';
  const nowMs = 1_700_000_000_000;

  const customData = encodeURIComponent(encodeCustomData({ nonce, creatorId, experienceId }));
  const payload = `ad_network=5450213213286189855&ad_unit=123456789&custom_data=${customData}&reward_amount=1&reward_item=gift_unlock&timestamp=${nowMs}&transaction_id=ssv_tx_999`;

  const sigRaw = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, new TextEncoder().encode(payload)),
  );
  const sigDerB64 = bytesToBase64Url(p1363ToDer(sigRaw));
  const fullQuery = `?${payload}&signature=${sigDerB64}&key_id=123456`;

  const okRes = await verifyGoogleSsvSignature(fullQuery, keys, { nowMs });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.transactionId, 'ssv_tx_999');
    assert.equal(okRes.customData.nonce, nonce);
    assert.equal(okRes.customData.creatorId, creatorId);
    assert.equal(okRes.customData.experienceId, experienceId);
  }

  // Tamper transaction_id -> rejected
  const tampered = fullQuery.replace('ssv_tx_999', 'ssv_tx_888');
  const badRes = await verifyGoogleSsvSignature(tampered, keys, { nowMs });
  assert.equal(badRes.ok, false);

  // Unknown key_id -> rejected
  const wrongKey = fullQuery.replace('key_id=123456', 'key_id=999999');
  assert.equal((await verifyGoogleSsvSignature(wrongKey, keys, { nowMs })).ok, false);

  // Expired timestamp -> rejected
  assert.equal((await verifyGoogleSsvSignature(fullQuery, keys, { nowMs: nowMs + 30 * 60 * 1000 })).ok, false);
});
