// The measurement client is frozen: its hash, its placement in the App script and its refusal of bad identities.

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MEASUREMENT_CLIENT_SOURCE, MEASUREMENT_PRODUCER } from '../src/measurement-producer.generated';
import { measurementScriptBody } from '../src/measurement-script';

const PAIRS: ReadonlyArray<readonly [string, string]> = [
  [`doc_${'0'.repeat(32)}`, '0'.repeat(32)],
  ['doc_0123456789abcdef0123456789abcdef', 'fedcba9876543210fedcba9876543210'],
  [`doc_${'f'.repeat(32)}`, 'a'.repeat(32)],
];

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

describe('measurement client', () => {
  it.each(PAIRS)('builds the frame script from the client program for %s and %s', (documentId, documentEpoch) => {
    const config = JSON.stringify({ documentId, documentEpoch }).replace(/</g, '\\u003c');
    const producerScript = `(()=>{const CONFIG=${config};${MEASUREMENT_CLIENT_SOURCE}})();`;
    const appScript = measurementScriptBody(documentId, documentEpoch);
    expect(appScript.startsWith(producerScript.slice(0, -5))).toBe(true);
    expect(appScript).toContain("const NAVIGATION_NAMESPACE='crewx:html-viewer-navigation';");
    expect(appScript.endsWith('})();')).toBe(true);
  });

  it('refuses an invalid identity', () => {
    expect(() => measurementScriptBody('doc_short', 'a'.repeat(32))).toThrow();
    expect(() => measurementScriptBody(`doc_${'a'.repeat(32)}`, 'A'.repeat(32))).toThrow();
  });

  it('holds the recorded client program', () => {
    expect(sha256(MEASUREMENT_CLIENT_SOURCE)).toBe(MEASUREMENT_PRODUCER.clientSha256);
  });

  it('keeps the client from ending or reopening a script when the frame serialises the document', () => {
    expect(MEASUREMENT_CLIENT_SOURCE).not.toMatch(/<\/script/iu);
    expect(MEASUREMENT_CLIENT_SOURCE).not.toContain('<!--');
  });
});
