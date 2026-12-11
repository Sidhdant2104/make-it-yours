import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDirectPublish } from '../supabase/functions/_shared/rewardSecurity.ts';

test('direct publish enforces creator ownership, non-revoked status, and validated photograph', () => {
  const creatorA = '11111111-1111-4111-8111-111111111111';
  const creatorB = '22222222-2222-4222-8222-222222222222';
  const validPhoto = `${creatorA}/photo-123.webp`;

  // Cross-user publish attempt -> rejected 403
  const crossUser = validateDirectPublish({
    actorId: creatorB,
    experienceCreatorId: creatorA,
    experienceStatus: 'draft',
    storagePath: validPhoto,
  });
  assert.equal(crossUser.ok, false);
  if (!crossUser.ok) assert.equal(crossUser.status, 403);

  // Unauthenticated / blank actor -> rejected 403
  const noActor = validateDirectPublish({
    actorId: '',
    experienceCreatorId: creatorA,
    experienceStatus: 'draft',
    storagePath: validPhoto,
  });
  assert.equal(noActor.ok, false);
  if (!noActor.ok) assert.equal(noActor.status, 403);

  // Revoked gift -> rejected 409
  const revoked = validateDirectPublish({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'revoked',
    storagePath: validPhoto,
  });
  assert.equal(revoked.ok, false);
  if (!revoked.ok) assert.equal(revoked.status, 409);

  // Missing photo -> rejected 400
  const noPhoto = validateDirectPublish({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'draft',
    storagePath: null,
  });
  assert.equal(noPhoto.ok, false);
  if (!noPhoto.ok) assert.equal(noPhoto.status, 400);

  // Valid owner draft -> allowed
  const valid = validateDirectPublish({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'draft',
    storagePath: validPhoto,
  });
  assert.equal(valid.ok, true);
  if (valid.ok) assert.equal(Boolean(valid.alreadyPublished), false);

  // Already published owner gift -> idempotent allowed
  const already = validateDirectPublish({
    actorId: creatorA,
    experienceCreatorId: creatorA,
    experienceStatus: 'published',
    storagePath: validPhoto,
  });
  assert.equal(already.ok, true);
  if (already.ok) assert.equal(already.alreadyPublished, true);
});
