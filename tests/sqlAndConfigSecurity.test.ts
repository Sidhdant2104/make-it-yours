import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRel(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

test('frontend source and config contain no service_role key, anonymous auth, localStorage photos, or ad scripts', () => {
  const srcDir = path.join(ROOT, 'src');
  const files = fs.readdirSync(srcDir).filter(f => f.endsWith('.ts') || f.endsWith('.tsx'));

  for (const file of files) {
    const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
    assert.equal(/service_role/i.test(content), false, `Found service_role reference in src/${file}`);
    assert.equal(/signInAnonymously/i.test(content), false, `Found signInAnonymously in src/${file}`);
    assert.equal(/solenne\.experiences\.v1/i.test(content), false, `Found insecure localStorage key in src/${file}`);
    assert.equal(/cdn\.jsdelivr\.net/i.test(content), false, `Found external jsdelivr CDN in src/${file}`);
    assert.equal(/adsbygoogle|googlesyndication|doubleclick|googletag/i.test(content), false, `Found ad reference in src/${file}`);
  }

  assert.equal(fs.existsSync(path.join(ROOT, 'src/RewardedAdModal.tsx')), false);
  const indexHtml = readRel('index.html');
  assert.equal(/adsbygoogle|googlesyndication|doubleclick/i.test(indexHtml), false);
});

test('self-hosted MediaPipe WASM files exist in public/mediapipe/wasm', () => {
  const wasmDir = path.join(ROOT, 'public/mediapipe/wasm');
  assert.equal(fs.existsSync(path.join(wasmDir, 'vision_wasm_internal.js')), true);
  assert.equal(fs.existsSync(path.join(wasmDir, 'vision_wasm_internal.wasm')), true);
});

test('database schema enforces RLS, private storage, triggers, quotas, CHECK constraints, and excludes reward_transactions', () => {
  const sql = readRel('supabase/schema.sql');
  assert.match(sql, /alter table public\.experiences enable row level security/i);
  assert.match(sql, /alter table public\.rate_limits enable row level security/i);
  assert.match(sql, /public = false/i);
  assert.match(sql, /char_length\(trim\(recipient_name\)\) between 1 and 80/i);
  assert.match(sql, /char_length\(message\) <= 500/i);
  assert.match(sql, /pg_column_size\(theme\) <= 2048/i);
  assert.match(sql, /pg_column_size\(animation_config\) <= 2048/i);
  assert.match(sql, /create trigger trg_enforce_experience_workflow/i);
  assert.match(sql, /create trigger trg_enforce_creator_quotas/i);
  assert.match(sql, /set search_path = ''/i);
  assert.match(sql, /e\.status = 'published'/i);
  assert.match(sql, /e\.revoked_at is null/i);
  assert.match(sql, /Authenticated users can delete their experience photos/i);
  assert.equal(/create policy "Authenticated users can upload experience photos"/i.test(sql), false);
  assert.equal(/reward_transactions/i.test(sql), false);
});

test('vercel.json includes restrictive CSP, HSTS, X-Frame-Options, and security headers', () => {
  const raw = readRel('vercel.json');
  const parsed = JSON.parse(raw) as {
    headers: Array<{ headers: Array<{ key: string; value: string }> }>;
  };
  const headerMap = new Map(parsed.headers[0].headers.map(h => [h.key.toLowerCase(), h.value]));

  const csp = headerMap.get('content-security-policy') || '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(/script-src[^;]*'unsafe-inline'/.test(csp), false);
  assert.equal(/script-src[^;]*'unsafe-eval'/.test(csp), false);
  assert.equal(/googlesyndication|doubleclick/i.test(csp), false);

  assert.match(headerMap.get('strict-transport-security') || '', /max-age=31536000/);
  assert.equal(headerMap.get('x-content-type-options'), 'nosniff');
  assert.equal(headerMap.get('x-frame-options'), 'DENY');
});

test('edge functions avoid cross-boundary imports, exclude obsolete ad functions, and implement CORS preflight headers', () => {
  const sharedUpload = readRel('supabase/functions/_shared/uploadValidation.ts');
  assert.equal(/\.\.\/\.\.\/\.\.\//.test(sharedUpload), false);

  const sharedSupabase = readRel('supabase/functions/_shared/supabase.ts');
  assert.match(sharedSupabase, /https:\/\/sollene-giftyourlovedones\.vercel\.app/);
  assert.match(sharedSupabase, /authorization, apikey, content-type, x-client-info/);
  assert.match(sharedSupabase, /Vary:\s*'Origin'/);
  assert.match(sharedSupabase, /status:\s*200/);

  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/create-reward-session')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'supabase/functions/gam-ssv-callback')), false);

  for (const fnPath of [
    'supabase/functions/upload-experience-photo/index.ts',
    'supabase/functions/manage-gift/index.ts',
    'supabase/functions/publish-gift/index.ts',
  ]) {
    const fnSrc = readRel(fnPath);
    assert.match(fnSrc, /ALLOWED_METHODS\s*=\s*'POST, OPTIONS'/);
    assert.match(fnSrc, /corsPreflightResponse\(req,\s*ALLOWED_METHODS\)/);
    assert.match(fnSrc, /jsonResponse\(req,\s*status,\s*body,\s*ALLOWED_METHODS\)/);
  }

  const getGiftSrc = readRel('supabase/functions/get-gift/index.ts');
  assert.match(getGiftSrc, /ALLOWED_METHODS\s*=\s*'GET, OPTIONS'/);
  assert.match(getGiftSrc, /corsPreflightResponse\(req,\s*ALLOWED_METHODS\)/);
  assert.match(getGiftSrc, /jsonResponse\(req,\s*status,\s*body,\s*ALLOWED_METHODS\)/);
});

test('workflow triggers recognize modern service_role session settings and publish-gift separates DB errors from idempotent conflicts', () => {
  for (const rel of [
    'supabase/schema.sql',
    'supabase/migrations/20261211193021_fix_service_role_trigger_detection.sql',
  ]) {
    const sql = readRel(rel);
    assert.match(sql, /coalesce\(current_setting\('role',\s*true\),\s*''\)\s*=\s*'service_role'/i, `Missing role GUC check in ${rel}`);
    assert.match(sql, /current_setting\('request\.jwt\.claims',\s*true\)/i, `Missing jwt.claims check in ${rel}`);
    assert.match(sql, /if\s+is_service\s+then/i, `Missing is_service guard in ${rel}`);
    assert.match(sql, /Immutable gift identifiers cannot be modified/i, `Missing immutability guard in ${rel}`);
    assert.match(sql, /Gifts must be published through the publish service/i, `Missing publish guard in ${rel}`);
  }

  const publishSrc = readRel('supabase/functions/publish-gift/index.ts');
  assert.match(publishSrc, /if\s*\(pubErr\)\s*\{\s*return\s+respond\(req,\s*500,/s);
  assert.match(publishSrc, /if\s*\(!published\)\s*\{/s);
  assert.match(publishSrc, /latest\.status\s*===\s*'published'/);
  assert.match(publishSrc, /idempotent:\s*true/);
  assert.match(publishSrc, /latest\.status\s*===\s*'revoked'/);
});
