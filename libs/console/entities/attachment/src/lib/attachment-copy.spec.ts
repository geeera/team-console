import { TestBed } from '@angular/core/testing';
import { provideConsoleI18n, TranslocoService } from '@console/shared/i18n';
import { deletedTextKeyOf, uploadFailureTextOf } from './attachment-copy';
import { attachmentFailureOfKind, type AttachmentFailure } from './attachment-failure';
import { JPEG_CLEAN_MAX_BYTES } from './jpeg-metadata';

describe('why an upload stopped', () => {
  const say = (failure: AttachmentFailure): string => {
    TestBed.configureTestingModule({ providers: [provideConsoleI18n()] });
    return uploadFailureTextOf(failure, TestBed.inject(TranslocoService)).replace(/\s/g, ' ');
  };

  it.each([
    [
      attachmentFailureOfKind('too-large', { limitBytes: 200_000_000 }),
      'Файл больше 200 МБ. Сожмите его или пришлите часть',
    ],
    [
      attachmentFailureOfKind('quota', { usedBytes: 2_000_000_000, limitBytes: 2_000_000_000 }),
      'Хранилище заполнено: занято 2 ГБ из 2 ГБ. Удалите ненужные файлы',
    ],
    [
      attachmentFailureOfKind('rate', { retryAfterSeconds: 700 }),
      'Слишком много загрузок подряд. Попробуйте через 12 мин',
    ],
    [attachmentFailureOfKind('budget'), 'На сегодня лимит загрузок исчерпан. Попробуйте завтра'],
    [
      attachmentFailureOfKind('metadata-size', { limitBytes: JPEG_CLEAN_MAX_BYTES }),
      'Фото больше 50 МБ: браузер не может убрать из него данные о месте съёмки, поэтому мы его не отправили. Уменьшите фото',
    ],
    // No numbers in the answer: a plain sentence, never «занято  из ».
    [attachmentFailureOfKind('quota'), 'Не удалось загрузить файл. Попробуйте ещё раз'],
  ])('%#: %o', (failure, text) => {
    expect(say(failure)).toBe(text);
  });

  it('tells an expired file from one its owner deleted', () => {
    expect(deletedTextKeyOf('expired')).toBe('attachments.file.expired');
    expect(deletedTextKeyOf('owner')).toBe('attachments.file.deleted');
    expect(deletedTextKeyOf(null)).toBe('attachments.file.deleted');
  });
});
