// Byte and text helpers for the pure engine core. No node: imports: Web Crypto, TextEncoder, TextDecoder and btoa are
// globals in Node and in the browser, so the core runs in both without Buffer.

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function randomBytes(count) {
  return crypto.getRandomValues(new Uint8Array(count));
}

export function randomHex(count) {
  return Array.from(randomBytes(count), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function textByteLength(text) {
  return new TextEncoder().encode(text).length;
}

// Same leniency as Buffer: characters outside the base64url alphabet are skipped, invalid UTF-8 becomes U+FFFD.
export function base64urlToText(value) {
  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (const char of value) {
    const index = BASE64URL.indexOf(char);
    if (index === -1) continue;
    buffer = ((buffer << 6) | index) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

// Standard base64 with padding, the same text Buffer#toString('base64') gives.
export function bytesToBase64(bytes) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
