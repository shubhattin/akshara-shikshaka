import { useState, type RefObject } from 'react';
import { lessonMentionToken, MAX_LESSON_REFS } from '~/agents/lesson_refs';
import type { LessonRefData } from '~/agents/ui_message';
import type { PickableLesson } from './LessonPicker';
import { findMentionTrigger } from './mention_search';
import { hasMention, insertMention, removeMention } from './mention_text';

/** Where the picked lesson goes: the `@` just typed, or the caret (`start` = `end`). */
type Place = { start: number; end: number };

/** The `@` this edit typed, when it starts a mention (at a word's start, one character added). */
export function typedAtSign(before: string, after: string, caret: number): Place | null {
  if (after.length !== before.length + 1 || after[caret - 1] !== '@') return null;
  const trigger = findMentionTrigger(after, caret);
  return trigger?.query === '' ? { start: trigger.start, end: caret } : null;
}

/**
 * Mentions of lessons for a textarea, picked in a popup. As with gestures the text is the source of
 * truth: a lesson stays mentioned while its `@lesson:akṣara#id` is in the text.
 */
export function useLessonMentions({
  text,
  setText,
  textareaRef,
  enabled,
  onAtSign
}: {
  text: string;
  setText: (text: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  enabled: boolean;
  /** Typing `@` opens the picker (off where `@` mentions gestures) */
  onAtSign: boolean;
}) {
  const [picked, setPicked] = useState<LessonRefData[]>([]);
  /** Not null while the picker is open */
  const [place, setPlace] = useState<Place | null>(null);
  const refs = enabled ? picked.filter((ref) => hasMention(text, lessonMentionToken(ref))) : [];
  const atLimit = refs.length >= MAX_LESSON_REFS;

  /** Open the picker for a mention at the caret (the toolbar button). */
  const startMention = () => {
    const caret = textareaRef.current?.selectionStart ?? text.length;
    setPlace({ start: caret, end: caret });
  };

  /** The admin typed: an `@` opens the picker. `next` is the text after it. */
  const onTyped = (next: string, caret: number) => {
    if (!enabled || !onAtSign || atLimit) return;
    const typed = typedAtSign(text, next, caret);
    if (typed) setPlace(typed);
  };

  const pick = (lesson: PickableLesson) => {
    if (!place || atLimit) return;
    const { id, text: akshara, lang_id, base_word_script_id, category_name } = lesson;
    const ref: LessonRefData = { id, text: akshara, lang_id, base_word_script_id, category_name };
    const next = insertMention(text, place.start, place.end, lessonMentionToken(ref));
    setText(next.text);
    setPicked((prev) => [...prev.filter((entry) => entry.id !== id), ref]);
    setPlace(null);
    requestAnimationFrame(() => {
      const textarea = textareaRef.current;
      textarea?.focus();
      textarea?.setSelectionRange(next.caret, next.caret);
    });
  };

  return {
    refs,
    setRefs: setPicked,
    clear: () => setPicked([]),
    removeRef: (ref: LessonRefData) => {
      setPicked((prev) => prev.filter((entry) => entry.id !== ref.id));
      setText(removeMention(text, lessonMentionToken(ref)));
    },
    startMention,
    onTyped,
    atLimit,
    picker: {
      open: enabled && place !== null,
      onClose: () => setPlace(null),
      onPick: pick,
      exclude: new Set(refs.map((ref) => ref.id))
    }
  };
}
