import { describe, expect, it } from 'vitest';
import { ANNOTATION_COPY, annotationText, type AnnotationCopyKey } from './annotation-copy';

const placeholders = (value: string): string[] => Array.from(value.matchAll(/\{\{\s*([a-zA-Z0-9_]+)/g), match => match[1]).sort();

describe('annotation editor copy', () => {
  it('has the same keys and the same {{placeholders}} in English and Korean', () => {
    expect(Object.keys(ANNOTATION_COPY.ko).sort()).toEqual(Object.keys(ANNOTATION_COPY.en).sort());
    for (const key of Object.keys(ANNOTATION_COPY.en) as AnnotationCopyKey[]) {
      expect(placeholders(ANNOTATION_COPY.ko[key]), key).toEqual(placeholders(ANNOTATION_COPY.en[key]));
    }
  });
  it('keeps English plain: no Korean text and no empty strings', () => {
    for (const [key, value] of Object.entries(ANNOTATION_COPY.en)) {
      expect(value, key).not.toMatch(/[ᄀ-ᇿ㄰-㆏가-힯]/);
      expect(value.trim(), key).not.toBe('');
    }
  });
  it('fills placeholders and leaves an unfilled one visible', () => {
    expect(annotationText('en', 'noteMove', { number: 2 })).toBe('Move sticky note 2');
    expect(annotationText('en', 'noteMove')).toContain('{{number}}');
  });
});
