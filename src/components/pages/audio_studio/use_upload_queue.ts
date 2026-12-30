import { useEffect, useReducer, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTRPC, useTRPCClient } from '~/api/client';
import { AUDIO_UPLOAD_TIMEOUT_MS, uploadAudioBlobToPresignedUrl } from '~/util/audio_recording';
import {
  NO_UPLOADS,
  deliverTake,
  isServerAnswer,
  startableTakes,
  uploadFailureMessage,
  uploadReducer,
  withSavedTake,
  type UploadTake
} from './audio_studio_state';
import {
  invalidateAudio,
  recordedTextOf,
  targetOf,
  textKeyOf,
  updateItems
} from './studio_queries';

/**
 * Sends a take and puts it on its item; null when an earlier try had done so. Until its file is in
 * storage each try has a new one: a URL expires, and is used up.
 */
function useSendTake() {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const queryClient = useQueryClient();
  return async (take: UploadTake, onUploaded: (s3_key: string) => void) => {
    const { item, clip, reuse } = take;
    const signal = AbortSignal.timeout(AUDIO_UPLOAD_TIMEOUT_MS);
    const text = recordedTextOf(item);
    const text_key = await textKeyOf(item);
    const upload = async () => {
      const target = await client.audio_assets.get_upload_audio_asset_url.mutate(
        { lang_id: item.lang_id, text, text_key, format: clip.format },
        { signal }
      );
      await uploadAudioBlobToPresignedUrl({
        uploadUrl: target.upload_url,
        blob: clip.blob,
        contentType: target.content_type,
        signal
      });
      return target.s3_key;
    };
    const attach = (s3_key: string) =>
      client.audio_assets.attach_recorded_audio.mutate(
        {
          target: targetOf(item),
          s3_key,
          text,
          text_key,
          lang_id: item.lang_id,
          reuse_same_word: reuse
        },
        { signal }
      );
    const saved = await deliverTake(take, { upload, onUploaded, attach });
    if (saved) {
      updateItems(queryClient, trpc, (items) => withSavedTake(items, take, saved, new Date()));
    }
    void invalidateAudio(queryClient, trpc);
    return saved;
  };
}

/** Takes on their way to the server, sent in the background and kept until it has them. */
export function useUploadQueue() {
  const [state, dispatch] = useReducer(uploadReducer, NO_UPLOADS);
  const send = useSendTake();
  const startedRef = useRef(new Set<string>());
  const { takes } = state;

  const upload = async (take: UploadTake) => {
    try {
      const saved = await send(take, (s3_key) =>
        dispatch({ type: 'uploaded', id: take.id, s3_key })
      );
      const others = saved?.also_attached_count ?? 0;
      dispatch({ type: 'confirm', id: take.id });
      if (others > 0) {
        toast.success(
          `${take.item.text}: +${others} identical ${others === 1 ? 'word' : 'words'} also filled`
        );
      }
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error('The upload failed.');
      dispatch({
        type: 'fail',
        id: take.id,
        error: uploadFailureMessage(error, navigator.onLine),
        // a server that could not save the take has deleted its file
        fileGone: isServerAnswer(error)
      });
    }
  };

  useEffect(() => {
    const started = startedRef.current;
    for (const { id, status } of takes) if (status !== 'waiting') started.delete(id);
    for (const take of startableTakes(takes)) {
      // an effect may run twice for the same takes
      if (started.has(take.id)) continue;
      started.add(take.id);
      dispatch({ type: 'start', id: take.id });
      void upload(take);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only a change of the takes starts one
  }, [takes]);

  const urlsRef = useRef(new Set<string>());
  useEffect(() => {
    const kept = new Set(takes.map(({ url }) => url));
    for (const url of urlsRef.current) if (!kept.has(url)) URL.revokeObjectURL(url);
    urlsRef.current = kept;
  }, [takes]);
  useEffect(() => {
    return () => {
      for (const url of urlsRef.current) URL.revokeObjectURL(url);
    };
  }, []);

  return { state, dispatch };
}

export type UploadQueue = ReturnType<typeof useUploadQueue>;

/** The take as the queue keeps it, with a URL of its own. */
export const newUploadTake = ({
  item,
  clip,
  reuse
}: Pick<UploadTake, 'item' | 'clip' | 'reuse'>): UploadTake => ({
  id: crypto.randomUUID(),
  item,
  clip: { blob: clip.blob, format: clip.format },
  url: URL.createObjectURL(clip.blob),
  reuse,
  status: 'waiting',
  error: null,
  uploadedS3Key: null
});
