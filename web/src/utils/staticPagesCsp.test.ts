import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Live nginx sends a script-src with a hash, which makes browsers ignore
// 'unsafe-inline': an inline <script> in a static page under public/ never
// runs in production (help translations and Back to top were dead that way).
// Scripts must be files on our own origin.
function htmlFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return htmlFiles(p);
    return n.endsWith('.html') ? [p] : [];
  });
}

describe('static pages under public/', () => {
  it('have no inline scripts (the live CSP blocks them)', () => {
    const bad: string[] = [];
    for (const f of htmlFiles(join(__dirname, '../../public'))) {
      for (const m of readFileSync(f, 'utf8').matchAll(/<script\b([^>]*)>/gi)) {
        if (!/\bsrc\s*=/i.test(m[1]) && !/application\/ld\+json/i.test(m[1])) bad.push(f);
      }
    }
    expect(bad).toEqual([]);
  });
});
