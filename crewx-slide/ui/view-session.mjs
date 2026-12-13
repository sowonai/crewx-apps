/** Uniform 12-character base62 session: 12*log2(62) = 71.45 random bits. */
export function createViewSession(random = globalThis.crypto) {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let id = "";
  const bytes = new Uint8Array(32);
  while (id.length < 12) {
    random.getRandomValues(bytes);
    for (const byte of bytes) {
      // Reject the biased tail (256 = 4*62 + 8).
      if (byte < 248) id += alphabet[byte % 62];
      if (id.length === 12) return id;
    }
  }
  return id;
}
