import { describe, expect, it } from 'vitest';
import { AssetCache, MAX_ASSET_CACHE_BYTES } from './asset-cache';

describe('the per-window asset cache', () => {
  it('keys entries by document and reference, and revalidates through the stored version', () => {
    const cache = new AssetCache();
    cache.set('doc-a', 'theme.css', 'sha256:blue', new TextEncoder().encode('blue'));
    cache.set('doc-b', 'theme.css', 'sha256:green', new TextEncoder().encode('green'));

    expect(cache.get('doc-a', 'theme.css')?.version).toBe('sha256:blue');
    expect(Array.from(cache.get('doc-a', 'theme.css')!.bytes)).toEqual(Array.from(new TextEncoder().encode('blue')));
    expect(cache.get('doc-c', 'theme.css')).toBeNull();
    expect(cache.byteLength).toBe(9);
  });

  it('evicts least-recently-used entries before exceeding the 16 MiB cap', () => {
    const cache = new AssetCache();
    const half = new Uint8Array(MAX_ASSET_CACHE_BYTES / 2);
    cache.set('doc-a', 'a.css', 'sha256:a', half);
    cache.set('doc-b', 'b.css', 'sha256:b', half);
    cache.get('doc-a', 'a.css');
    cache.set('doc-c', 'c.css', 'sha256:c', new Uint8Array(1));

    expect(cache.byteLength).toBeLessThanOrEqual(MAX_ASSET_CACHE_BYTES);
    expect(cache.get('doc-a', 'a.css')).not.toBeNull();
    expect(cache.get('doc-b', 'b.css')).toBeNull();
    expect(cache.get('doc-c', 'c.css')).not.toBeNull();
  });

  it('clears all retained bytes on a forced refresh', () => {
    const cache = new AssetCache();
    cache.set('doc-a', 'image.png', 'sha256:image', new Uint8Array(128));
    cache.clear();
    expect(cache.byteLength).toBe(0);
    expect(cache.get('doc-a', 'image.png')).toBeNull();
  });
});
