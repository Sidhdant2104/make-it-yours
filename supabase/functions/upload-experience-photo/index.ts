import { corsHeaders, enforceRateLimit, jsonResponse, requireAuthenticatedCreator } from '../_shared/supabase.ts';
import { MAX_UPLOAD_BYTES, validateImageBinary } from '../_shared/uploadValidation.ts';

const MAX_OBJECTS_PER_CREATOR = 30;
const MAX_BYTES_PER_CREATOR = 50 * 1024 * 1024;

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

    const allowed = await enforceRateLimit(admin, `upload:${user.id}`, 15, 3600);
    if (!allowed) {
      return jsonResponse(req, 429, { error: 'Upload limit reached. Please wait a little before uploading again.' });
    }

    const form = await req.formData().catch(() => null);
    if (!form) {
      return jsonResponse(req, 400, { error: 'Invalid upload request.' });
    }
    const file = form.get('file');
    if (!(file instanceof File)) {
      return jsonResponse(req, 400, { error: 'No photograph file was provided.' });
    }
    if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
      return jsonResponse(req, 400, { error: 'Photograph must be under 5 MB.' });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const validation = validateImageBinary(bytes, {
      declaredMime: file.type || undefined,
      maxBytes: MAX_UPLOAD_BYTES,
      requireDimensions: true,
    });
    if (!validation.ok) {
      return jsonResponse(req, 400, { error: validation.reason });
    }

    // Enforce per-creator storage quota before accepting new uploads
    const { data: existingObjects, error: listError } = await admin.storage
      .from('experience-photos')
      .list(user.id, { limit: 100 });
    if (listError) {
      return jsonResponse(req, 500, { error: 'Could not verify storage quota.' });
    }
    const items = existingObjects || [];
    const totalBytes = items.reduce((sum, item) => sum + Number((item.metadata as { size?: number } | null)?.size || 0), 0);
    if (items.length >= MAX_OBJECTS_PER_CREATOR || totalBytes + bytes.byteLength > MAX_BYTES_PER_CREATOR) {
      return jsonResponse(req, 429, {
        error: 'Your storage quota is full. Delete an older gift before uploading a new photograph.',
      });
    }

    const photoId = crypto.randomUUID();
    const storagePath = `${user.id}/${photoId}.${validation.ext}`;

    const { error: uploadError } = await admin.storage.from('experience-photos').upload(storagePath, bytes, {
      contentType: validation.mime,
      upsert: false,
    });
    if (uploadError) {
      return jsonResponse(req, 500, { error: 'Could not store your photograph securely.' });
    }

    return jsonResponse(req, 200, {
      storagePath,
      width: validation.width,
      height: validation.height,
    });
  } catch {
    return jsonResponse(req, 500, { error: 'Upload failed. Please try again.' });
  }
});
