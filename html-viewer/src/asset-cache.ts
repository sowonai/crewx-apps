export const MAX_ASSET_CACHE_BYTES = 16 * 1024 * 1024;

export interface CachedAsset {
  version: string;
  bytes: Uint8Array;
}

/** A per-screen LRU cache for approved asset bytes, bounded independently of the number of documents opened. */
export class AssetCache {
  private readonly entries = new Map<string, CachedAsset>();
  private retainedBytes = 0;

  get byteLength(): number {
    return this.retainedBytes;
  }

  get(documentId: string, reference: string): CachedAsset | null {
    const key = this.key(documentId, reference);
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(documentId: string, reference: string, version: string, source: Uint8Array): void {
    const key = this.key(documentId, reference);
    const previous = this.entries.get(key);
    if (previous) {
      this.retainedBytes -= previous.bytes.byteLength;
      this.entries.delete(key);
    }
    if (source.byteLength > MAX_ASSET_CACHE_BYTES) return;
    const bytes = new Uint8Array(source);
    while (this.retainedBytes + bytes.byteLength > MAX_ASSET_CACHE_BYTES) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      const evicted = this.entries.get(oldest)!;
      this.entries.delete(oldest);
      this.retainedBytes -= evicted.bytes.byteLength;
    }
    this.entries.set(key, { version, bytes });
    this.retainedBytes += bytes.byteLength;
  }

  clear(): void {
    this.entries.clear();
    this.retainedBytes = 0;
  }

  private key(documentId: string, reference: string): string {
    return JSON.stringify([documentId, reference]);
  }
}
