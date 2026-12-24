import type { AttachmentDto } from '@shared/contracts';
import { attachmentFixture } from './attachment.fixture';
import {
  guessedLookOf,
  isViewable,
  lookOf,
  namePiecesOf,
  pastedNameOf,
  uploadNameOf,
} from './attachment-file';

describe('attachment files', () => {
  it('previews only the contract’s inline types, whatever the kind says', () => {
    expect(lookOf(attachmentFixture({ mediaType: 'image/png' }))).toBe('image');
    expect(lookOf(attachmentFixture({ mediaType: 'video/mp4', kind: 'video' }))).toBe('video');
    expect(lookOf(attachmentFixture({ mediaType: 'application/octet-stream', kind: 'image' }))).toBe('file');
    const svg = { ...attachmentFixture(), mediaType: 'image/svg+xml' } as unknown as AttachmentDto;
    expect(lookOf(svg)).toBe('file');
    expect(lookOf(attachmentFixture({ mediaType: null }))).toBe('file');
    expect(isViewable(attachmentFixture({ state: 'deleted' }))).toBe(false);
    expect(guessedLookOf('video/quicktime')).toBe('video');
  });

  it('keeps the end of a long name', () => {
    expect(namePiecesOf('short.png')).toEqual({ head: 'short.png', tail: '' });
    expect(namePiecesOf('a very long file name.docx')).toEqual({
      head: 'a very long file n',
      tail: 'ame.docx',
    });
    expect(namePiecesOf(`${'😀'.repeat(20)}.png`).tail).toBe(`${'😀'.repeat(4)}.png`);
  });

  it('names a pasted picture by its moment, and leaves a named one alone', () => {
    const now = new Date(2026, 11, 23, 14, 5);
    const pasted = (name: string, type: string): string =>
      pastedNameOf(new File(['x'], name, { type }), 'Снимок экрана', now);
    expect(pasted('image.png', 'image/png')).toBe('Снимок экрана 23.12.2026 14-05.png');
    expect(pasted('', 'image/jpeg')).toBe('Снимок экрана 23.12.2026 14-05.jpg');
    expect(pasted('plan.png', 'image/png')).toBe('plan.png');
    expect(pasted('image.svg', 'image/svg+xml')).toBe('image.svg');
  });

  it('gives the server a name it takes', () => {
    const long = uploadNameOf(`${'a'.repeat(400)}.tar.gz`, 'Файл');
    expect([...long].length).toBeLessThanOrEqual(200);
    expect(long.endsWith('.tar.gz')).toBe(true);
    expect(uploadNameOf('   ', 'Файл')).toBe('Файл');
  });
});
