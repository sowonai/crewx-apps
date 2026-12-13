import test from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { createDeck } from '../lib/templates.mjs';
import { ffmpegCandidates } from '../lib/video-jobs.mjs';

test('a fictional deck request produces a structured deck', () => {
  const deck = createDeck({
    id: 'sample-deck',
    name: 'Fictional Launch',
    description: 'A fictional presentation for a sample project.',
    customer: '',
    template: 'tech',
    sample: false,
    locale: 'en',
  });
  assert.equal(deck.id, 'sample-deck');
  assert.ok(deck.slides.length > 0);
});

test('Windows media paths are assembled from path segments', () => {
  assert.deepEqual(ffmpegCandidates('win32'), [
    win32.join('C:', 'Program Files', 'ffmpeg', 'bin', 'ffmpeg.exe'),
    win32.join('C:', 'ffmpeg', 'bin', 'ffmpeg.exe'),
  ]);
});
