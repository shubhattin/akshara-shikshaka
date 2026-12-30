import type {
  GestureRefData,
  ImageAttachmentData,
  LessonRefData,
  TextAttachmentData
} from '~/agents/ui_message';

export type ComposerMessage = {
  text: string;
  refs: GestureRefData[];
  /** Lessons mentioned in the text */
  lessons: LessonRefData[];
  /** Text files (or large pastes) attached to the message */
  attachments: TextAttachmentData[];
  /** Uploaded images attached to the message (metadata only; the bytes are in S3) */
  images: ImageAttachmentData[];
};

/** A message of text alone (suggestions). */
export const textMessage = (text: string): ComposerMessage => ({
  text,
  refs: [],
  lessons: [],
  attachments: [],
  images: []
});

/** What `@` mentions; `all` has gestures on `@` and lessons on a button. */
export type ComposerMentions = 'none' | 'gestures' | 'lessons' | 'all';

export const mentionsGestures = (kinds: ComposerMentions) =>
  kinds === 'gestures' || kinds === 'all';
export const mentionsLessons = (kinds: ComposerMentions) => kinds === 'lessons' || kinds === 'all';
