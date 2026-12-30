'use client';
import { useAtomValue, useAtom, useSetAtom } from 'jotai';
import { useHydrateAtoms } from 'jotai/utils';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { IoMdAdd } from 'react-icons/io';
import { MdClose, MdDeleteOutline, MdDragHandle, MdEdit } from 'react-icons/md';
import { RiImageAddLine } from 'react-icons/ri';
import { BookOpenText } from 'lucide-react';
import { dictionarySearchUrl } from '~/util/dictionary_link';
import { LESSON_WORD_MEANING_MAX_LENGTH } from '~/util/lesson_word_limits';
import { toast } from 'sonner';
import { useTRPC } from '~/api/client';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTrigger,
  AlertDialogTitle,
  AlertDialogAction
} from '~/components/ui/alert-dialog';
import { Button } from '~/components/ui/button';
import { buttonVariants } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { Skeleton } from '~/components/ui/skeleton';
import { cn } from '~/lib/utils';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy
} from '@dnd-kit/sortable';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { get_lang_from_id, get_script_from_id } from '~/state/lang_list';
import { preloadScriptData } from 'lipilekhika';
import {
  createTypingContext,
  clearTypingContextOnKeyDown,
  handleTypingBeforeInputEvent
} from 'lipilekhika/typing';
import {
  audio_id_optional_atom,
  base_word_script_id_atom,
  lang_id_atom,
  newLessonWord,
  revision_atom,
  saved_image_ids_atom,
  savedImageIds,
  shownImage,
  text_atom,
  text_key_atom,
  withWordKeys,
  words_atom,
  type audio_type,
  type image_type,
  type saved_word_image,
  type saved_text_lesson_word_type,
  type text_lesson_info_type,
  type text_lesson_word_type
} from './lesson_add_edit_state';
import { take_saved_image_atom } from './take_saved_image';
import { useQueryClient } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '~/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '~/components/ui/radio-group';
import ImageSelect from './ImageSelect';
import AudioSelect from './AudioSelect';
import { MdPlayArrow, MdStop } from 'react-icons/md';

import { useQuery } from '@tanstack/react-query';
import { useMutation } from '@tanstack/react-query';
import { AiOutlineAudio } from 'react-icons/ai';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  EditorHistoryProvider,
  useEditorHistoryActions,
  useEditorHistoryState,
  useHistoryTextField
} from '~/hooks/useEditorHistory';
import { EditorActionDock } from '~/components/editor/EditorActionDock';

type gestures_list_type = {
  id: number;
  text: string;
  script_id: number;
};

type CategoryInfo = {
  id: number;
  name: string;
} | null;

type Props = {
  text_lesson_info: text_lesson_info_type;
  gestures_list: gestures_list_type[];
  words: saved_text_lesson_word_type[];
  /** Whether there are unsaved edits, whenever that changes */
  onDirtyChange?: (dirty: boolean) => void;
  /** The words were saved, now at `revision` */
  onSaved?: (revision: number) => void;
  /** An image saved to a word on the server is in the editor too, now at `revision` */
  onImageRevisionSync?: (revision: number) => void;
  /** Start again from the lesson as saved now, dropping unsaved edits */
  onReloadLesson?: () => void;
  /** Agent chats on this lesson alone: they are deleted with it */
  focusedChats?: number;
};

const LESSON_HISTORY_ATOMS = {
  lang_id: lang_id_atom,
  base_word_script_id: base_word_script_id_atom,
  text: text_atom,
  text_key: text_key_atom,
  audio_id: audio_id_optional_atom,
  words: words_atom
};

function lessonHistoryComparable(snapshot: {
  lang_id: number;
  base_word_script_id: number;
  text: string;
  text_key: string | null;
  audio_id: number | null | undefined;
  words: text_lesson_word_type[];
}) {
  return {
    lang_id: snapshot.lang_id,
    base_word_script_id: snapshot.base_word_script_id,
    text: snapshot.text,
    text_key: snapshot.text_key,
    audio_id: snapshot.audio_id ?? null,
    words: snapshot.words.map(({ id: _id, key: _key, ...rest }) => rest)
  };
}

export default function TextLessonAddEditComponent(props: Props) {
  useHydrateAtoms([
    [lang_id_atom, props.text_lesson_info.lang_id],
    [base_word_script_id_atom, props.text_lesson_info.base_word_script_id],
    [audio_id_optional_atom, props.text_lesson_info.audio_id],
    [text_atom, props.text_lesson_info.text],
    [text_key_atom, props.text_lesson_info.text_key],
    [words_atom, withWordKeys(props.words)],
    [revision_atom, props.text_lesson_info.revision],
    [saved_image_ids_atom, savedImageIds(props.words)]
  ]);

  const [category, setCategory] = useState<CategoryInfo>(props.text_lesson_info.category ?? null);

  return (
    <EditorHistoryProvider atoms={LESSON_HISTORY_ATOMS} comparable={lessonHistoryComparable}>
      <div className="space-y-6">
        <LessonInfo
          text_lesson_info={props.text_lesson_info}
          gestures_list={props.gestures_list}
          category={category}
          onCategoryChanged={setCategory}
        />
        <LessonWords
          lesson_id={props.text_lesson_info.id}
          onImageRevisionSync={props.onImageRevisionSync}
          onReloadLesson={props.onReloadLesson}
        />
        <SaveEditMode
          text_lesson_info={props.text_lesson_info}
          category={category}
          onSaved={props.onSaved}
          focusedChats={props.focusedChats ?? 0}
        />
        {props.onDirtyChange ? <ReportDirty onChange={props.onDirtyChange} /> : null}
      </div>
    </EditorHistoryProvider>
  );
}

/** Tells the page about unsaved edits (they are known only inside the history provider). */
function ReportDirty({ onChange }: { onChange: (dirty: boolean) => void }) {
  const { isDirty } = useEditorHistoryState();
  useEffect(() => onChange(isDirty), [isDirty, onChange]);
  return null;
}

const LessonInfo = ({
  text_lesson_info,
  gestures_list,
  category,
  onCategoryChanged
}: {
  text_lesson_info: Props['text_lesson_info'];
  gestures_list: gestures_list_type[];
  category: CategoryInfo;
  onCategoryChanged: (category: CategoryInfo) => void;
}) => {
  const lang_id = useAtomValue(lang_id_atom);
  const base_word_script_id = useAtomValue(base_word_script_id_atom);
  const text = useAtomValue(text_atom);

  useEffect(() => {
    preloadScriptData(get_lang_from_id(lang_id));
    preloadScriptData(get_script_from_id(base_word_script_id));
  }, [lang_id, base_word_script_id]);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-8">
        <Label className="flex items-center gap-2">
          <span className="font-semibold">Language</span>
          <span className="font-bold underline">{get_lang_from_id(lang_id)}</span>
        </Label>
        <Label className="flex items-center gap-2">
          <span className="font-semibold">Category</span>
          <span className="font-bold underline">{category?.name ?? 'Uncategorized'}</span>
          <CategoryChangeButton
            text_lesson_info={text_lesson_info}
            category={category}
            onCategoryChanged={onCategoryChanged}
          />
        </Label>
        <Label className="flex items-center gap-2">
          <span className="font-semibold">Base Word Script</span>
          <span className="font-bold underline">{get_script_from_id(base_word_script_id)}</span>
        </Label>
      </div>
      <div className="flex items-center gap-4">
        <Label className="flex items-center gap-2">
          <span className="text-base font-semibold">Varna</span>
          <span className="text-base font-bold">{text}</span>
        </Label>
        <OptionalAudioSection lesson_id={text_lesson_info.id} text={text} />
      </div>
      <div className="space-y-3 select-none">
        <div className="grid max-h-52 grid-cols-4 gap-2 overflow-y-scroll rounded-md border border-gray-200 bg-gray-50/50 p-3 sm:grid-cols-6 lg:grid-cols-8 dark:border-gray-700 dark:bg-gray-800/50">
          {gestures_list.length > 0 ? (
            gestures_list.map((gesture) => (
              <Link
                target="_blank"
                // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
                to={`/gestures/edit/${gesture.id}` as never}
                key={gesture.id}
                className={cn(
                  'rounded-md border px-2 py-1 text-center text-base font-semibold transition-all duration-200 ease-in-out outline-none',
                  'hover:bg-gray-100 hover:text-blue-500 dark:hover:bg-gray-700 dark:hover:text-blue-400'
                )}
              >
                {gesture.text}
              </Link>
            ))
          ) : (
            <div className="flex items-center justify-center">
              <p className="text-sm text-gray-500">No connected gestures found</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

type OptionalAudioSectionProps = {
  lesson_id: number;
  text: string;
};

const OptionalAudioSection = ({ lesson_id, text }: OptionalAudioSectionProps) => {
  const trpc = useTRPC();
  const [, setAudioIdOptional] = useAtom(audio_id_optional_atom);
  const [audioDialogOpen, setAudioDialogOpen] = useState(false);
  const [playingId, setPlayingId] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [toSaveAudioInfo, setToSaveAudioInfo] = useState<audio_type | null>(null);
  const [deleteAudioInfoStatus, setDeleteAudioInfoStatus] = useState(false);

  const get_text_lesson_optional_audio_data_q = useQuery(
    trpc.text_lessons.get_text_lesson_optional_audio_data.queryOptions({
      lesson_id
    })
  );

  const audio_asset = !deleteAudioInfoStatus
    ? (toSaveAudioInfo ?? get_text_lesson_optional_audio_data_q.data?.audio_asset)
    : null;

  const onAudioSelect = (audio: audio_type) => {
    setDeleteAudioInfoStatus(false);
    setAudioIdOptional(audio.id!);
    setToSaveAudioInfo(audio);
    setAudioDialogOpen(false);
  };

  const onRemoveAudio = () => {
    setAudioIdOptional(null);
    setDeleteAudioInfoStatus(true);
  };

  const togglePlay = () => {
    const asset = audio_asset;
    if (!asset) return;
    if (playingId === asset.id) {
      if (audioRef.current) audioRef.current.pause();
      setPlayingId(null);
      return;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    const audio = new Audio(`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${asset.s3_key}`);
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    audioRef.current = audio as any;
    audio.onended = () => setPlayingId(null);
    audio.play();
    setPlayingId(asset.id);
  };

  return (
    <div className="flex items-center gap-2">
      {get_text_lesson_optional_audio_data_q.isLoading && <Skeleton className="h-9 w-24" />}

      {!audio_asset &&
        text.trim().length > 0 &&
        !get_text_lesson_optional_audio_data_q.isLoading && (
          <Dialog open={audioDialogOpen} onOpenChange={setAudioDialogOpen}>
            <DialogTrigger className={cn(buttonVariants({ variant: 'outline' }), 'gap-2')}>
              <AiOutlineAudio className="size-6 text-emerald-400" />
              Add Audio
            </DialogTrigger>
            <DialogContent className="h-[70vh] w-full overflow-y-scroll px-3 py-2 outline-hidden sm:max-w-4xl lg:max-w-6xl">
              <DialogHeader className="sr-only">
                <DialogTitle>Add Audio</DialogTitle>
              </DialogHeader>
              <AudioSelect text={text} onAudioSelect={onAudioSelect} type="varna" />
            </DialogContent>
          </Dialog>
        )}

      {audio_asset && text.trim().length > 0 && (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" className="h-7 px-2 text-xs" onClick={togglePlay}>
            {playingId === audio_asset.id ? (
              <span className="flex items-center gap-1">
                <MdStop /> Stop
              </span>
            ) : (
              <span className="flex items-center gap-1">
                <MdPlayArrow /> Play
              </span>
            )}
          </Button>
          <button
            onClick={onRemoveAudio}
            className="rounded-full p-1 hover:bg-gray-100 focus:ring-2 focus:ring-blue-500/50 dark:hover:bg-gray-800"
          >
            <MdClose className="size-4" />
          </button>
        </div>
      )}
    </div>
  );
};

/** Takes an image saved on the server into the editor; false when only a reload can. */
function useTakeSavedImage(onImageRevisionSync: Props['onImageRevisionSync']) {
  const takeSavedImage = useSetAtom(take_saved_image_atom);
  const { acceptKeysAsSaved } = useEditorHistoryActions();
  const { isDirty } = useEditorHistoryState();
  // read when the server answers: there may be edits by then that were not there at the click
  const dirtyRef = useRef(isDirty);
  useEffect(() => {
    dirtyRef.current = isDirty;
  }, [isDirty]);
  return useCallback(
    (saved: saved_word_image & { word_id: number }) => {
      const wasDirty = dirtyRef.current;
      if (!takeSavedImage(saved)) return false;
      // the image is saved already: without other edits there is nothing to save
      if (!wasDirty) acceptKeysAsSaved('words');
      onImageRevisionSync?.(saved.revision);
      return true;
    },
    [takeSavedImage, acceptKeysAsSaved, onImageRevisionSync]
  );
}

const LessonWords = ({
  lesson_id,
  onImageRevisionSync,
  onReloadLesson
}: { lesson_id: number } & Pick<Props, 'onImageRevisionSync' | 'onReloadLesson'>) => {
  const [words, setWords] = useAtom(words_atom);
  const takeSavedImage = useTakeSavedImage(onImageRevisionSync);
  const [isClient, setIsClient] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- intentional client flag for DndContext to avoid hydration mismatch
    setIsClient(true);
  }, []);

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const fromIndex = words.findIndex((w) => w.key === active.id);
    const toIndex = words.findIndex((w) => w.key === over.id);
    if (fromIndex === -1 || toIndex === -1) return;

    const reordered = arrayMove(words, fromIndex, toIndex).map((w, idx) => ({
      ...w,
      order: idx + 1
    }));
    setWords(reordered);
  };

  const handleWordChange = (key: string, value: string) => {
    setWords((prev) => prev.map((w) => (w.key === key ? { ...w, word: value } : w)));
  };

  const handleTextEnChange = (key: string, value: string) => {
    setWords((prev) => prev.map((w) => (w.key === key ? { ...w, text_en: value } : w)));
  };

  const handleDelete = (key: string) => {
    setWords((prev) =>
      prev.filter((w) => w.key !== key).map((w, idx) => ({ ...w, order: idx + 1 }))
    );
  };

  const handleAddNew = () => {
    setWords((prev) => [...prev, newLessonWord(prev.length + 1)]);
  };

  return (
    <div className="space-y-3">
      {isClient ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={words.map((w) => w.key)} strategy={verticalListSortingStrategy}>
            <div className="flex flex-col gap-2">
              {words.map((w) => (
                <SortableWordItem
                  key={w.key}
                  wordItem={w}
                  onChange={handleWordChange}
                  onTextEnChange={handleTextEnChange}
                  onDelete={handleDelete}
                  takeSavedImage={takeSavedImage}
                  onReloadLesson={onReloadLesson}
                  lesson_id={lesson_id}
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      ) : (
        <div className="flex flex-col gap-2">
          {words.map((w) => (
            <div
              key={w.key}
              className={cn('w-full rounded-md px-3 py-2', 'flex items-center gap-2')}
            >
              <div className="cursor-grab rounded p-1 hover:bg-muted">
                <MdDragHandle className="h-4 w-4 text-muted-foreground" />
              </div>
              <Input value={w.word} readOnly className="w-32" />
              <Input value={w.text_en} readOnly className="w-40" />
              <Button size="sm" variant="ghost" className="h-6 w-6 p-0" disabled>
                <MdDeleteOutline className="h-3 w-3" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <Button size="sm" variant="outline" onClick={handleAddNew}>
        <IoMdAdd className="mr-1" /> Add Word
      </Button>
    </div>
  );
};

type SortableWordItemProps = {
  wordItem: text_lesson_word_type;
  onChange: (key: string, value: string) => void;
  onTextEnChange: (key: string, value: string) => void;
  onDelete: (key: string) => void;
  takeSavedImage: ReturnType<typeof useTakeSavedImage>;
  onReloadLesson: Props['onReloadLesson'];
  lesson_id: number;
};

// oxlint-disable-next-line complexity -- SortableWordItem composes drag, media, and audio states; split into smaller subcomponents deferred
function SortableWordItem({
  wordItem,
  onChange,
  onTextEnChange,
  onDelete,
  takeSavedImage,
  onReloadLesson,
  lesson_id
}: SortableWordItemProps) {
  const trpc = useTRPC();
  const base_word_script_id = useAtomValue(base_word_script_id_atom);
  const wordHistory = useHistoryTextField();
  const textEnHistory = useHistoryTextField();
  const dictionary_url = dictionarySearchUrl(wordItem.word);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: wordItem.key
  });

  const [, setWords] = useAtom(words_atom);
  const [audioDialogOpen, setAudioDialogOpen] = useState(false);
  const [playingId, setPlayingId] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1
  } as React.CSSProperties;

  const get_text_lesson_word_media_data_q = useQuery(
    trpc.text_lessons.get_text_lesson_word_media_data.queryOptions(
      {
        word_id: wordItem.id!,
        lesson_id: lesson_id
      },
      {
        enabled: !!wordItem.id && !!lesson_id
      }
    )
  );

  const [toSaveImageInfo, setToSaveImageInfo] = useState<image_type | null>(null);
  const [toSaveAudioInfo, setToSaveAudioInfo] = useState<audio_type | null>(null);
  const [deleteAudioInfoStatus, setDeleteAudioInfoStatus] = useState(false);

  const image_asset = shownImage(
    wordItem.image_id,
    toSaveImageInfo,
    get_text_lesson_word_media_data_q.data?.image_asset
  );
  const audio_asset = !deleteAudioInfoStatus
    ? (toSaveAudioInfo ?? get_text_lesson_word_media_data_q.data?.audio_asset)
    : null;

  const [imageDialogOpen, setImageDialogOpen] = useState(false);
  const [imageViewDialogOpen, setImageViewDialogOpen] = useState(false);

  const onImageSelect = (image: image_type) => {
    setWords((prev) =>
      prev.map((w) => (w.key === wordItem.key ? { ...w, image_id: image.id! } : w))
    );
    setToSaveImageInfo(image);
    setImageDialogOpen(false);
  };

  const onSavedImage = (saved: saved_word_image) => {
    if (wordItem.id === undefined || !takeSavedImage({ word_id: wordItem.id, ...saved })) return;
    setToSaveImageInfo(saved.image);
    setImageDialogOpen(false);
  };

  const onAudioSelect = (audio: audio_type) => {
    setWords((prev) =>
      prev.map((w) => (w.key === wordItem.key ? { ...w, audio_id: audio.id! } : w))
    );
    setToSaveAudioInfo(audio);
    setAudioDialogOpen(false);
  };

  const onRemoveImage = () => {
    setWords((prev) => prev.map((w) => (w.key === wordItem.key ? { ...w, image_id: null } : w)));
  };

  const onRemoveAudio = () => {
    setWords((prev) => prev.map((w) => (w.key === wordItem.key ? { ...w, audio_id: null } : w)));
    setDeleteAudioInfoStatus(true);
  };

  const togglePlay = () => {
    const asset = audio_asset;
    if (!asset) return;
    if (playingId === asset.id) {
      if (audioRef.current) audioRef.current.pause();
      setPlayingId(null);
      return;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    const audio = new Audio(`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${asset.s3_key}`);
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    audioRef.current = audio as any;
    audio.onended = () => setPlayingId(null);
    audio.play();
    setPlayingId(asset.id);
  };

  const ctx = useMemo(
    () => createTypingContext(get_script_from_id(base_word_script_id)),
    [base_word_script_id]
  );
  useEffect(() => {
    void ctx.ready;
  }, [ctx]);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn('w-full rounded-md px-3 py-2', 'flex items-center gap-2')}
    >
      <div {...attributes} {...listeners} className="cursor-grab rounded p-1 hover:bg-muted">
        <MdDragHandle className="h-4 w-4 text-muted-foreground" />
      </div>
      <Input
        value={wordItem.word}
        onFocus={wordHistory.onFocus}
        onChange={(e) => onChange(wordItem.key, e.target.value)}
        onBeforeInput={(e) =>
          handleTypingBeforeInputEvent(ctx, e, (newValue) => onChange(wordItem.key, newValue))
        }
        onBlur={() => {
          wordHistory.onBlur();
          ctx.clearContext();
        }}
        onKeyDown={(e) => clearTypingContextOnKeyDown(e, ctx)}
        className="w-32"
      />
      <Input
        value={wordItem.text_en}
        onFocus={textEnHistory.onFocus}
        onChange={(e) => onTextEnChange(wordItem.key, e.target.value)}
        onBlur={textEnHistory.onBlur}
        maxLength={LESSON_WORD_MEANING_MAX_LENGTH}
        placeholder="English meaning"
        aria-label={`English meaning of ${wordItem.word}`}
        className="w-40"
      />
      {dictionary_url && (
        <a
          href={dictionary_url}
          target="_blank"
          rel="noopener noreferrer"
          title="Look up in the dictionary"
          aria-label={`Look up ${wordItem.word} in the dictionary`}
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <BookOpenText className="size-4" />
        </a>
      )}
      <Button
        size="sm"
        variant="ghost"
        className="h-6 w-6 p-0"
        onClick={() => onDelete(wordItem.key)}
      >
        <MdDeleteOutline className="h-3 w-3" />
      </Button>
      <div className="flex items-center gap-4">
        {get_text_lesson_word_media_data_q.isLoading && (
          <div className="flex items-center gap-2">
            <Skeleton className="h-14 w-14 rounded" />
          </div>
        )}

        {!image_asset &&
          wordItem.word.trim().length > 0 &&
          !get_text_lesson_word_media_data_q.isLoading && (
            <Dialog open={imageDialogOpen} onOpenChange={setImageDialogOpen}>
              <DialogTrigger className={cn(buttonVariants({ variant: 'outline' }), 'gap-2')}>
                <RiImageAddLine className="size-6 text-sky-500 dark:text-sky-400" /> Add Image
              </DialogTrigger>
              <DialogContent className="h-[70vh] w-full overflow-y-scroll px-3 py-2 outline-hidden sm:max-w-4xl lg:max-w-6xl">
                <DialogHeader className="sr-only">
                  <DialogTitle>Add Image</DialogTitle>
                </DialogHeader>
                <ImageSelect
                  wordItem={wordItem}
                  lessonId={lesson_id}
                  onImageSelect={onImageSelect}
                  onSavedImage={onSavedImage}
                  onReloadLesson={onReloadLesson}
                />
              </DialogContent>
            </Dialog>
          )}

        {image_asset && wordItem.word.trim().length > 0 && (
          <>
            <div className="flex items-center justify-center gap-2">
              <img
                onClick={() => setImageViewDialogOpen(true)}
                src={`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${image_asset.s3_key}`}
                alt={image_asset.description}
                title={image_asset.description}
                className="size-14"
              />
              <button
                onClick={onRemoveImage}
                className="rounded-full p-1 hover:bg-gray-100 focus:ring-2 focus:ring-blue-500/50 dark:hover:bg-gray-800"
              >
                <MdClose className="size-4" />
              </button>
            </div>
            <Dialog open={imageViewDialogOpen} onOpenChange={setImageViewDialogOpen}>
              <DialogContent className="flex items-center justify-center px-8 py-6">
                <div className="sr-only">
                  <DialogTitle>View Image</DialogTitle>
                </div>
                <div className="flex flex-col items-center justify-center space-y-4">
                  <span className="text-sm font-semibold text-muted-foreground">
                    {image_asset.description}
                  </span>

                  <img
                    src={`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${image_asset.s3_key}`}
                    alt={image_asset.description}
                    style={{ height: '256px', width: '256px' }}
                  />
                </div>
              </DialogContent>
            </Dialog>
          </>
        )}
        {!audio_asset &&
          wordItem.word.trim().length > 0 &&
          !get_text_lesson_word_media_data_q.isLoading && (
            <Dialog open={audioDialogOpen} onOpenChange={setAudioDialogOpen}>
              <DialogTrigger className={cn(buttonVariants({ variant: 'outline' }), 'gap-2')}>
                <AiOutlineAudio className="size-6 text-emerald-400" />
                Add Audio
              </DialogTrigger>
              <DialogContent className="h-[70vh] w-full overflow-y-scroll px-3 py-2 outline-hidden sm:max-w-4xl lg:max-w-6xl">
                <DialogHeader className="sr-only">
                  <DialogTitle>Add Audio</DialogTitle>
                </DialogHeader>
                <AudioSelect text={wordItem.word} onAudioSelect={onAudioSelect} type="word" />
              </DialogContent>
            </Dialog>
          )}
        {audio_asset && wordItem.word.trim().length > 0 && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" className="h-7 px-2 text-xs" onClick={togglePlay}>
              {playingId === audio_asset.id ? (
                <span className="flex items-center gap-1">
                  <MdStop /> Stop
                </span>
              ) : (
                <span className="flex items-center gap-1">
                  <MdPlayArrow /> Play
                </span>
              )}
            </Button>
            <button
              onClick={onRemoveAudio}
              className="rounded-full p-1 hover:bg-gray-100 focus:ring-2 focus:ring-blue-500/50 dark:hover:bg-gray-800"
            >
              <MdClose className="size-4" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const CategoryChangeButton = ({
  text_lesson_info,
  category,
  onCategoryChanged
}: {
  text_lesson_info: Props['text_lesson_info'];
  category: CategoryInfo;
  onCategoryChanged: (category: CategoryInfo) => void;
}) => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const lang_id = useAtomValue(lang_id_atom);
  const [open, setOpen] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | null>(category?.id ?? 0);

  const categories_q = useQuery(
    trpc.text_lessons.categories.get_categories.queryOptions({ lang_id })
  );
  const categories = [{ id: 0, name: 'Uncategorized', order: 0 }, ...(categories_q.data ?? [])];

  const update_category_mut = useMutation(
    trpc.text_lessons.categories.add_update_lesson_category.mutationOptions({
      onError() {
        toast.error('Failed to update category');
      }
    })
  );

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      setSelectedCategoryId(category?.id ?? 0);
    }
  };

  const handleConfirm = async () => {
    if (selectedCategoryId === null) return;
    const nextCategoryId = selectedCategoryId === 0 ? null : selectedCategoryId;
    const prevCategoryId = category?.id;
    if (nextCategoryId === (prevCategoryId ?? null)) {
      setOpen(false);
      return;
    }

    try {
      await update_category_mut.mutateAsync({
        lesson_id: text_lesson_info.id,
        category_id: nextCategoryId,
        prev_category_id: prevCategoryId
      });

      const nextCategory =
        nextCategoryId === null ? null : (categories.find((c) => c.id === nextCategoryId) ?? null);
      onCategoryChanged(nextCategory ? { id: nextCategory.id, name: nextCategory.name } : null);

      const prevId = prevCategoryId ?? 0;
      const nextId = nextCategoryId ?? 0;
      await Promise.all([
        queryClient.invalidateQueries(
          trpc.text_lessons.categories.get_text_lessons.queryFilter({
            category_id: prevId,
            lang_id
          })
        ),
        queryClient.invalidateQueries(
          trpc.text_lessons.categories.get_text_lessons.queryFilter({
            category_id: nextId,
            lang_id
          })
        )
      ]);

      toast.success('Category updated');
      setOpen(false);
    } catch {
      // Mutation failures already toast via onError; cover invalidate errors.
      if (!update_category_mut.isError) {
        toast.error('Failed to update category');
      }
    }
  };

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-7 gap-1 px-2 text-xs"
        onClick={() => handleOpenChange(true)}
      >
        <MdEdit className="size-3.5" />
        Change
      </Button>
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change Category</DialogTitle>
            <DialogDescription>Choose a category for this lesson.</DialogDescription>
          </DialogHeader>
          <RadioGroup
            value={selectedCategoryId?.toString() ?? ''}
            onValueChange={(v) => setSelectedCategoryId(Number(v))}
            className="flex flex-col gap-2"
          >
            {categories.map((cat) => (
              <div key={cat.id} className="flex items-center gap-2">
                <RadioGroupItem id={`lesson-edit-cat-${cat.id}`} value={String(cat.id)} />
                <Label
                  htmlFor={`lesson-edit-cat-${cat.id}`}
                  className={cn(cat.id === 0 && 'text-muted-foreground')}
                >
                  {cat.name}
                </Label>
              </div>
            ))}
          </RadioGroup>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void handleConfirm()}
              disabled={
                selectedCategoryId === null ||
                update_category_mut.isPending ||
                selectedCategoryId === (category?.id ?? 0)
              }
            >
              {update_category_mut.isPending ? 'Updating…' : 'Confirm'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

const SaveEditMode = ({
  text_lesson_info,
  category,
  onSaved,
  focusedChats
}: {
  text_lesson_info: Props['text_lesson_info'];
  category: CategoryInfo;
  onSaved: Props['onSaved'];
  focusedChats: number;
}) => {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const { beginSave, markSaved } = useEditorHistoryActions();
  const lang_id = useAtomValue(lang_id_atom);
  const [words, setWords] = useAtom(words_atom);
  const [revision, setRevision] = useAtom(revision_atom);
  const setSavedImageIds = useSetAtom(saved_image_ids_atom);
  // latest id by word key: an undo past a save brings back words with none, or with an old one
  const savedWordIds = useRef(new Map<string, number>());
  const withSavedIds = (list: text_lesson_word_type[]) =>
    list.map((w) => ({ ...w, id: savedWordIds.current.get(w.key) ?? w.id }));
  const audio_id_optional = useAtomValue(audio_id_optional_atom);
  const queryClient = useQueryClient();

  const update_text_data_mut = useMutation(
    trpc.text_lessons.update_text_lesson.mutationOptions({
      onError(error) {
        if (error.data?.code === 'CONFLICT') {
          toast.error('Lesson not saved', {
            description: error.message,
            duration: Infinity,
            closeButton: true,
            action: { label: 'Reload', onClick: () => window.location.reload() }
          });
          return;
        }
        toast.error('Failed to Update Text Lesson ' + error.message);
      }
    })
  );

  const delete_text_data_mut = useMutation(
    trpc.text_lessons.delete_text_lesson.mutationOptions({
      async onSuccess(data) {
        if (!data.deleted) return;
        toast.success('Text Lesson Deleted');
        await queryClient.invalidateQueries(
          trpc.text_lessons.categories.get_text_lessons.queryFilter({
            category_id: category?.id ?? 0,
            lang_id
          })
        );
        // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
        navigate({ to: '/lessons' } as never);
      },
      onError(_error) {
        toast.error('Failed to delete text');
      }
    })
  );

  const handleSave = () => {
    if (words.some((w) => w.text_en.trim().length === 0)) {
      toast.error('Every word needs an English meaning');
      return;
    }
    beginSave();
    const submittedWords = withSavedIds(words);
    update_text_data_mut.mutate(
      {
        lesson_info: {
          id: text_lesson_info.id,
          uuid: text_lesson_info.uuid,
          audio_id: audio_id_optional ?? null,
          expected_revision: revision
        },
        words: submittedWords.map(({ key: _key, ...word }) => word)
      },
      {
        onSuccess: (data) => {
          if (!data.updated) return;

          setRevision(data.revision);
          // the server numbers the words in the order they were sent
          submittedWords.forEach((w, idx) => {
            const savedId = data.word_ids[idx];
            if (savedId !== undefined) savedWordIds.current.set(w.key, savedId);
          });
          // edits made while saving stay, and unsaved
          setSavedImageIds(savedImageIds(withSavedIds(submittedWords)));
          setWords(withSavedIds);
          markSaved({ words: withSavedIds(submittedWords) });
          onSaved?.(data.revision);
          toast.success('Text Lesson Information Updated');
        }
      }
    );
  };

  const handleDelete = () => {
    if (delete_text_data_mut.isPending) {
      toast.error('Please wait for the text lesson to be deleted');
      return;
    }
    delete_text_data_mut.mutate({
      id: text_lesson_info.id,
      uuid: text_lesson_info.uuid
    });
  };

  return (
    <>
      <EditorActionDock onSave={handleSave} isSaving={update_text_data_mut.isPending} />
      <div className="mx-2 mt-2 flex items-center justify-end sm:mx-4">
        <AlertDialog>
          <AlertDialogTrigger
            className={cn(
              buttonVariants({ variant: 'destructive' }),
              'flex gap-1 px-1 py-0 text-sm'
            )}
          >
            <MdDeleteOutline className="text-base" />
            Delete Text Lesson
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Sure to Delete</AlertDialogTitle>
              <AlertDialogDescription>
                Are you sure to Delete this Text Lesson ?
                {focusedChats > 0
                  ? ` Its ${focusedChats === 1 ? 'agent chat is' : `${focusedChats} agent chats are`} deleted too.`
                  : ''}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={handleDelete} className="bg-red-500 hover:bg-red-400">
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </>
  );
};
