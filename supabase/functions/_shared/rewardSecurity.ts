export const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const UUID_ANY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type GiftWorkflowStatus = 'draft' | 'pending_reward' | 'reward_verified' | 'published' | 'revoked';

/**
 * Pure authorization & state validator for direct creator gift publication.
 */
export function validateDirectPublish(params: {
  actorId: string;
  experienceCreatorId: string;
  experienceStatus: GiftWorkflowStatus;
  storagePath: string | null | undefined;
}): { ok: true; alreadyPublished?: boolean } | { ok: false; reason: string; status: number } {
  if (!params.actorId || params.actorId !== params.experienceCreatorId) {
    return { ok: false, reason: 'You do not have permission to publish this gift.', status: 403 };
  }
  if (params.experienceStatus === 'revoked') {
    return { ok: false, reason: 'Revoked gifts cannot be republished.', status: 409 };
  }
  if (!params.storagePath) {
    return { ok: false, reason: 'A validated photograph is required before publishing.', status: 400 };
  }
  if (params.experienceStatus === 'published') {
    return { ok: true, alreadyPublished: true };
  }
  return { ok: true };
}
