import {
  ATTACHMENT_NAME_MAX_LENGTH,
  cleanAttachmentName,
  isInlineAttachmentMediaType,
  type AttachmentDto,
  type AttachmentKind,
  type AttachmentWithFramesDto,
} from '@shared/contracts';

/** What a row's icon and layout go by. */
export type AttachmentLook = 'image' | 'video' | 'file';

/** Only what the server decided from the content is ever previewed, and only from the contract's inline list. */
export function lookOf(file: AttachmentDto): AttachmentLook {
  if (file.mediaType === null || !isInlineAttachmentMediaType(file.mediaType)) {
    return 'file';
  }
  return file.mediaType.startsWith('image/') ? 'image' : 'video';
}

/** The icon while the server has not seen the content yet: the browser's guess, never a reason to preview. */
export function guessedLookOf(type: string): AttachmentLook {
  return type.startsWith('image/') ? 'image' : type.startsWith('video/') ? 'video' : 'file';
}

/** Ready to show in the viewer: an image or a video that still exists. */
export function isViewable(file: AttachmentDto): boolean {
  return file.state === 'ready' && lookOf(file) !== 'file';
}

/** A file as a list gives it, with a video's frames, or as an upload answers it, without them. */
export type ShownAttachment = AttachmentDto & Partial<Pick<AttachmentWithFramesDto, 'frames'>>;

/** The picture that stands for a video before it plays: its first frame that still exists. */
export function posterOf(file: ShownAttachment): AttachmentDto | null {
  return file.frames?.find((frame) => frame.state === 'ready' && lookOf(frame) === 'image') ?? null;
}

export const KIND_LABEL_KEYS: Readonly<Record<AttachmentKind, string>> = {
  image: 'attachments.kind.image',
  video: 'attachments.kind.video',
  audio: 'attachments.kind.audio',
  pdf: 'attachments.kind.pdf',
  text: 'attachments.kind.text',
  file: 'attachments.kind.file',
};

/** The characters kept at the end of a cut name: a short extension with a little of the name before it. */
const TAIL_LENGTH = 8;

/**
 * A name in two pieces for a one-line row: `head` is cut with an ellipsis where it does not fit, `tail` (the extension
 * and the characters before it) always shows. By code points, so a pair is never split.
 */
export function namePiecesOf(name: string): { readonly head: string; readonly tail: string } {
  const points = [...name];
  if (points.length <= TAIL_LENGTH * 2) {
    return { head: name, tail: '' };
  }
  return { head: points.slice(0, -TAIL_LENGTH).join(''), tail: points.slice(-TAIL_LENGTH).join('') };
}

const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** Browsers give a pasted picture no name of its own: Chrome and Safari say `image.png` for every one. */
const UNNAMED_PASTE = /^(?:image\.\w+)?$/i;

/** `dd.mm.yyyy hh-mm` in the reader's own time, the same in every language: part of a file name, not a sentence. */
function stampOf(at: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  const day = `${two(at.getDate())}.${two(at.getMonth() + 1)}.${String(at.getFullYear())}`;
  return `${day} ${two(at.getHours())}-${two(at.getMinutes())}`;
}

/** The name a pasted file is uploaded under; `screenshotLabel` is «Снимок экрана» in the active language. */
export function pastedNameOf(file: File, screenshotLabel: string, now: Date): string {
  const extension = Object.hasOwn(EXTENSION_BY_TYPE, file.type) ? EXTENSION_BY_TYPE[file.type] : undefined;
  return extension !== undefined && UNNAMED_PASTE.test(file.name)
    ? `${screenshotLabel} ${stampOf(now)}.${extension}`
    : file.name;
}

/**
 * The name the server will accept: cleaned as it cleans it, and a longer one cut in the middle so its extension stays.
 * A name with nothing to read becomes `fallback`.
 */
export function uploadNameOf(raw: string, fallback: string): string {
  const points = [...raw];
  const cut =
    points.length <= ATTACHMENT_NAME_MAX_LENGTH
      ? raw
      : `${points.slice(0, ATTACHMENT_NAME_MAX_LENGTH - 21).join('')}…${points.slice(-20).join('')}`;
  return cleanAttachmentName(cut) ?? fallback;
}
