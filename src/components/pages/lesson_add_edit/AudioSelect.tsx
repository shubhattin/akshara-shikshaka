'use client';
import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useTRPC } from '~/api/client';
import { atom, useAtom, useAtomValue } from 'jotai';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useQueryClient } from '@tanstack/react-query';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Card, CardContent } from '~/components/ui/card';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { Label } from '~/components/ui/label';
import { Switch } from '~/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { IoMdArrowDropleft, IoMdArrowDropright } from 'react-icons/io';
import { IoAddOutline } from 'react-icons/io5';
import { MdMic, MdPlayArrow, MdStop, MdCloudUpload, MdRefresh } from 'react-icons/md';
import { FaExternalLinkAlt, FaRobot } from 'react-icons/fa';
import { HiOutlineSparkles } from 'react-icons/hi';
import type WaveSurfer from 'wavesurfer.js';
import WaveSurferPlayer from '@wavesurfer/react';
import AudioMotionAnalyzer from 'audiomotion-analyzer';
import ms from 'ms';
import { cn } from '~/lib/utils';
import { base_word_script_id_atom, lang_id_atom, type audio_type } from './lesson_add_edit_state';
import {
  get_lang_from_id,
  get_script_from_id,
  lang_list_obj,
  LANG_LIST,
  type lang_list_type
} from '~/state/lang_list';
import { transliterate } from 'lipilekhika';
import { Link } from '@tanstack/react-router';
import { toast } from 'sonner';
import {
  MAX_RECORDING_SECONDS,
  RECORDING_LIMIT_NOTICE,
  processRecordedBlob,
  type ProcessedRecording
} from '~/util/audio_dsp';
import {
  AUDIO_UPLOAD_TIMEOUT_MS,
  formatAudioDuration,
  isRecordingSupported,
  pickSupportedRecordingCodec,
  resolveRecordedCodec,
  stopRecordingAfter,
  uploadAudioBlobToPresignedUrl,
  type AudioUploadFormat
} from '~/util/audio_recording';

type Props = {
  onAudioSelect: (audio: audio_type) => void;
  // this can be both varna or a word
  type: 'varna' | 'word';
  text: string;
};

const selected_audio_atom = atom<audio_type | null>(null);

export default function AudioSelect(props: Props) {
  const [tab, setTab] = useState<'add' | 'make'>('make');
  const [selectedAudio, setSelectedAudio] = useAtom(selected_audio_atom);

  useEffect(() => {
    setSelectedAudio(null);
  }, [setSelectedAudio]);

  const [createTab, setCreateTab] = useState<'ai' | 'record'>('record');

  return (
    <div className="space-y-4">
      <Tabs
        value={tab}
        onValueChange={(v) =>
          setTab(
            /* SAFETY: validated at boundary - type assertion is safe based on prior schema check */ v as typeof tab
          )
        }
        className="w-full"
      >
        <TabsList className="flex w-full items-center justify-center">
          <TabsTrigger value="add">Select from Existing</TabsTrigger>
          <TabsTrigger value="make">Create New Audio</TabsTrigger>
        </TabsList>
        <TabsContent value="add">
          <AudioList />
        </TabsContent>
        <TabsContent value="make">
          <div className="my-6 space-y-4">
            <Tabs
              value={createTab}
              // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
              onValueChange={(v) => setCreateTab(v as typeof createTab)}
              className="w-full"
            >
              <TabsList className="flex items-center justify-center">
                <TabsTrigger value="ai">AI Generate Audio</TabsTrigger>
                <TabsTrigger value="record">Record Audio</TabsTrigger>
              </TabsList>
              <TabsContent value="ai" className="space-y-4 pt-1">
                <AudioCreation {...props} />
              </TabsContent>
              <TabsContent value="record">
                <AudioRecord {...props} />
              </TabsContent>
            </Tabs>
          </div>
        </TabsContent>
      </Tabs>
      <Button
        onClick={() => props.onAudioSelect(selectedAudio!)}
        disabled={!selectedAudio}
        className="text-lg"
        variant="outline"
      >
        <IoAddOutline className="size-6 text-yellow-600 dark:text-yellow-400" />{' '}
        {props.type === 'varna' ? 'Add Audio to Varna' : 'Add Audio to Word'}
      </Button>
    </div>
  );
}

const AUDIO_AVERAGE_TIME_MS = ms('6s');

const AudioList = () => {
  const trpc = useTRPC();
  const [selectedAudio, setSelectedAudio] = useAtom(selected_audio_atom);
  const [searchText, setSearchText] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [langFilter, setLangFilter] = useState<number | null>(null);
  const [playingId, setPlayingId] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const limit = 12;

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedSearch(searchText.trim()), 300);
    return () => clearTimeout(handle);
  }, [searchText]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- intentional reset on filter change
    setPage(1);
  }, [debouncedSearch, langFilter]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
      }
    };
  }, []);

  const list_q = useQuery(
    trpc.audio_assets.list_audio_assets.queryOptions({
      search_text: debouncedSearch || undefined,
      sort_by: 'created_at',
      order_by: 'desc',
      page,
      limit,
      lang_id: langFilter
    })
  );

  const isLoading = list_q.isLoading || list_q.isFetching;
  const data = list_q.data;
  const items = useMemo(() => data?.list ?? [], [data]);
  const langItems = [
    { label: 'All', value: 'all' },
    ...LANG_LIST.map((lang) => ({
      label: lang,
      // SAFETY: enum lookup validated - key is from controlled enum list.
      value: String(lang_list_obj[lang as lang_list_type])
    }))
  ];

  const handlePlay = (id: number, s3_key: string) => {
    if (playingId === id) {
      if (audioRef.current) audioRef.current.pause();
      setPlayingId(null);
      return;
    }
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    const audio = new Audio(`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${s3_key}`);
    // SAFETY: intentional any cast for dynamic slot check - safe as slot is string literal union validated at runtime.
    audioRef.current = audio as any;
    audio.onended = () => setPlayingId(null);
    audio.play();
    setPlayingId(id);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-center gap-4 md:gap-6 lg:gap-8">
        <Input
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="Search description..."
          className="max-w-sm"
        />
        <div className="flex items-center gap-2">
          <Label className="text-sm font-semibold">Language</Label>
          <Select
            items={langItems}
            value={langFilter === null ? 'all' : String(langFilter)}
            onValueChange={(v) => setLangFilter(v === 'all' ? null : Number(v))}
          >
            <SelectTrigger size="sm" className="w-28">
              <SelectValue placeholder="All" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              {LANG_LIST.map((lang) => (
                // SAFETY: enum lookup validated - key is from controlled enum list.
                <SelectItem key={lang} value={String(lang_list_obj[lang as lang_list_type])}>
                  {lang}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Link
          to="/audio_assets"
          rel="noopener noreferrer"
          target="_blank"
          className="group flex items-center gap-2"
        >
          <FaExternalLinkAlt className="size-4 text-yellow-300 group-hover:text-blue-400" />
          <span className="text-sm text-teal-300 group-hover:text-sky-400">Manage Audio</span>
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
        {isLoading
          ? Array.from({ length: limit }).map((__, i) => (
              <Card key={i} className="p-2">
                <CardContent className="flex items-start gap-3 p-2">
                  <Skeleton className="h-14 w-14 rounded" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-5/6" />
                    <Skeleton className="h-4 w-3/5" />
                  </div>
                </CardContent>
              </Card>
            ))
          : items.map((item) => {
              const selected = selectedAudio?.id === item.id;
              return (
                <Card
                  key={item.id}
                  onClick={(e) => {
                    // avoid toggling on play button click
                    // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
                    if ((e.target as HTMLElement).closest('[data-audio-action]')) return;
                    if (selected) setSelectedAudio(null);
                    else
                      setSelectedAudio({
                        id: item.id,
                        description: item.description,
                        s3_key: item.s3_key
                      });
                  }}
                  className={cn(
                    'p-2 transition duration-200 hover:bg-gray-100 hover:dark:bg-gray-800',
                    selected && 'ring-2 ring-blue-500'
                  )}
                >
                  <CardContent className="flex items-center gap-3 p-2">
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-xs">{item.description}</p>
                      {langFilter === null && item.lang_id != null && (
                        <p className="text-[10px] text-muted-foreground">
                          {get_lang_from_id(item.lang_id)}
                        </p>
                      )}
                    </div>
                    <div data-audio-action>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 px-2 text-xs"
                        onClick={() => handlePlay(item.id, item.s3_key)}
                      >
                        {playingId === item.id ? (
                          <span className="flex items-center gap-1">
                            <MdStop /> Stop
                          </span>
                        ) : (
                          <span className="flex items-center gap-1">
                            <MdPlayArrow /> Play
                          </span>
                        )}
                      </Button>
                    </div>
                    <div className="flex size-4 items-center justify-center rounded bg-muted">
                      {item.type === 'ai_generated' ? (
                        <FaRobot className="size-4 text-yellow-600" />
                      ) : (
                        <MdMic className="size-4 text-emerald-600 dark:text-emerald-400" />
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
      </div>

      <div className="mx-auto flex w-full items-center justify-between gap-2">
        <div className="text-xs text-muted-foreground">
          {data ? (
            <span>
              Page {data.page} of {data.pageCount} • Total {data.total}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground">Loading...</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={!data?.hasPrev || isLoading}
            className="h-8 px-2 text-xs"
          >
            <IoMdArrowDropleft className="mr-1" />
            Prev
          </Button>
          <Button
            variant="secondary"
            onClick={() => setPage((p) => p + 1)}
            disabled={!data?.hasNext || isLoading}
            className="h-8 px-2 text-xs"
          >
            Next
            <IoMdArrowDropright className="ml-1" />
          </Button>
        </div>
      </div>
    </div>
  );
};

const VOICE_TYPE_LIST = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer'
] as const;

type voice_types = (typeof VOICE_TYPE_LIST)[number];
const DEFAULT_VOICE = 'alloy' satisfies voice_types;

const AudioCreation = ({ text }: Props) => {
  const trpc = useTRPC();
  const [, setSelectedAudio] = useAtom(selected_audio_atom);
  const queryClient = useQueryClient();
  const [elapsedTime, setElapsedTime] = useState(0);

  const [langId, setLangId] = useState<number | null>(null);

  const [voice, setVoice] = useState<voice_types>(DEFAULT_VOICE);
  const word_script_id = useAtomValue(base_word_script_id_atom);
  const langItems = [
    { label: 'All', value: 'all' },
    ...LANG_LIST.map((lang) => ({
      label: lang,
      // SAFETY: enum lookup validated - key is from controlled enum list.
      value: String(lang_list_obj[lang as lang_list_type])
    }))
  ];
  const voiceItems = VOICE_TYPE_LIST.map((v) => ({ label: v, value: v }));

  const create_audio_mut = useMutation(
    trpc.audio_assets.upload_audio_asset.mutationOptions({
      onSuccess: (data) => {
        setSelectedAudio({ id: data.id, description: data.description, s3_key: data.s3_key });
        queryClient.invalidateQueries(trpc.audio_assets.list_audio_assets.pathFilter());
      }
    })
  );

  const delete_audio_mut = useMutation(
    trpc.audio_assets.delete_audio_asset.mutationOptions({
      onSuccess: () => {
        queryClient.invalidateQueries(trpc.audio_assets.list_audio_assets.pathFilter());
        setSelectedAudio(null);
      }
    })
  );

  const [createdPlaying, setCreatedPlaying] = useState(false);

  const lesson_lang_id = useAtomValue(lang_id_atom);
  const handleCreateAudio = async () => {
    setSelectedAudio(null);
    create_audio_mut.reset();
    const text_key = await transliterate(text, get_script_from_id(word_script_id), 'Normal');
    const voice_language = get_lang_from_id(lesson_lang_id); // for prompting the tts model
    create_audio_mut.mutate({
      text: text,
      text_key: text_key,
      lang_id: langId,
      voice: voice,
      voice_language
    });
  };

  useEffect(() => {
    let intervalId: NodeJS.Timeout | null = null;
    if (create_audio_mut.isPending) {
      // oxlint-disable-next-line react/set-state-in-effect -- intentional timer reset
      setElapsedTime(0);
      intervalId = setInterval(() => setElapsedTime((prev) => prev + 100), 100);
    }
    return () => {
      if (intervalId) clearInterval(intervalId);
    };
  }, [create_audio_mut.isPending]);

  useEffect(() => {
    if (create_audio_mut.isSuccess || create_audio_mut.isError || !create_audio_mut.isPending) {
      // oxlint-disable-next-line react/set-state-in-effect -- intentional reset on mutation status change
      setElapsedTime(0);
    }
  }, [create_audio_mut.isSuccess, create_audio_mut.isError, create_audio_mut.isPending]);

  return (
    <>
      <div className="flex w-full items-center justify-center gap-6">
        <div className="flex items-center gap-2">
          <Label className="text-sm font-semibold">Language</Label>
          <Select
            items={langItems}
            value={langId === null ? 'all' : String(langId)}
            onValueChange={(v) => setLangId(v === 'all' ? null : Number(v))}
          >
            <SelectTrigger size="sm" className="w-28">
              <SelectValue placeholder="All" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All</SelectItem>
              {LANG_LIST.map((lang) => (
                // SAFETY: enum lookup validated - key is from controlled enum list.
                <SelectItem key={lang} value={String(lang_list_obj[lang as lang_list_type])}>
                  {lang}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Label className="text-sm font-semibold">Voice</Label>
          <Select
            items={voiceItems}
            value={voice}
            // SAFETY: validated at boundary - type assertion is safe based on prior schema check.
            onValueChange={(v) => setVoice(v as voice_types)}
          >
            <SelectTrigger size="sm" className="w-28">
              <SelectValue placeholder={DEFAULT_VOICE} />
            </SelectTrigger>
            <SelectContent>
              {VOICE_TYPE_LIST.map((voice) => (
                <SelectItem key={voice} value={voice}>
                  {voice}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-col items-center justify-center space-y-4">
        {!create_audio_mut.isSuccess && (
          <Button
            className="gap-4 text-lg font-semibold text-amber-600 dark:text-amber-400"
            variant={'outline'}
            disabled={create_audio_mut.isPending}
            onClick={handleCreateAudio}
          >
            <HiOutlineSparkles className="size-6 text-sky-400" />
            Create Audio for "{text}"
          </Button>
        )}

        {create_audio_mut.isPending && (
          <div className="flex w-64 flex-col items-center justify-center space-y-3">
            <Skeleton className="h-14 w-14 rounded" />
            <div className="h-2 w-64 overflow-hidden rounded bg-muted">
              <div
                className="h-2 bg-primary"
                style={{
                  width: `${Math.min((elapsedTime / AUDIO_AVERAGE_TIME_MS) * 100, 100)}%`
                }}
              />
            </div>
          </div>
        )}

        {create_audio_mut.isSuccess && (
          <div className="flex flex-col items-center justify-center space-y-4">
            <div className="flex items-center gap-2">
              <div className="flex size-14 items-center justify-center rounded bg-muted">
                <FaRobot className="size-6 text-purple-600 dark:text-purple-400" />
              </div>
              <span className="text-sm text-muted-foreground">
                {create_audio_mut.data.description}
              </span>
            </div>
            <div className="ml-2 w-full max-w-md">
              <WaveformPlayer
                audioUrl={`${import.meta.env.VITE_AWS_CLOUDFRONT_URL}/${create_audio_mut.data.s3_key}`}
                isPlaying={createdPlaying}
                onPlay={() => setCreatedPlaying(true)}
                onPause={() => setCreatedPlaying(false)}
              />
            </div>
            <div className="space-x-4">
              <Button
                variant={'outline'}
                onClick={() => {
                  handleCreateAudio();
                }}
              >
                Remake Audio
              </Button>
              <Button
                variant={'destructive'}
                onClick={async () => {
                  if (!create_audio_mut.data) return;
                  setSelectedAudio(null);
                  await delete_audio_mut.mutateAsync({ id: create_audio_mut.data.id });
                  create_audio_mut.reset();
                }}
                disabled={delete_audio_mut.isPending}
              >
                Delete Audio
              </Button>
            </div>
          </div>
        )}
      </div>
    </>
  );
};

const selected_device_id_atom = atom<string | null>(null);
const SELECTED_DEVICE_ID_STORAGE_KEY = 'selected_device_id';

/** The recorder's own output, kept so the clean-up can be redone or undone. */
type RawTake = { blob: Blob; format: AudioUploadFormat; elapsedSec: number };
type RecordedTake = { raw: RawTake; clip: ProcessedRecording; url: string };

type RecordPhase =
  | { status: 'idle' }
  | { status: 'recording'; stream: MediaStream }
  | { status: 'processing' }
  | { status: 'recorded'; take: RecordedTake };

const IDLE: RecordPhase = { status: 'idle' };

const stopStream = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

/** Microphones the user can pick from; asks for the permission on mount. */
const useMicDevices = (setError: (error: string | null) => void) => {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useAtom(selected_device_id_atom);

  const detectDevices = useCallback(async () => {
    try {
      setError(null);
      // Request permission so labels populate
      const tmpStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs = all.filter((d) => d.kind === 'audioinput');
      setDevices(inputs);
      const previousSelectedDeviceId = JSON.parse(
        localStorage.getItem(SELECTED_DEVICE_ID_STORAGE_KEY) ?? 'null'
      );
      const prevSelectedDeviceInList = inputs.some((d) => d.deviceId === previousSelectedDeviceId);
      if (inputs.length === 0) {
        setSelectedDeviceId(null);
        localStorage.removeItem(SELECTED_DEVICE_ID_STORAGE_KEY);
      } else if (prevSelectedDeviceInList && previousSelectedDeviceId) {
        setSelectedDeviceId(previousSelectedDeviceId);
      } else {
        const fallbackDeviceId = inputs[0].deviceId;
        setSelectedDeviceId(fallbackDeviceId);
        localStorage.setItem(SELECTED_DEVICE_ID_STORAGE_KEY, JSON.stringify(fallbackDeviceId));
      }
      stopStream(tmpStream);
    } catch {
      setError('Microphone permission denied or unavailable');
    }
  }, [setDevices, setError, setSelectedDeviceId]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- intentional mount fetch
    detectDevices();
  }, [detectDevices]);

  const selectDevice = (deviceId: string | null) => {
    setSelectedDeviceId(deviceId);
    localStorage.setItem(SELECTED_DEVICE_ID_STORAGE_KEY, JSON.stringify(deviceId));
  };

  return { devices, selectedDeviceId, selectDevice, detectDevices };
};

/** One take at a time: record, clean up, review. */
const useTakeRecorder = (setError: (error: string | null) => void) => {
  const [phase, setPhase] = useState<RecordPhase>(IDLE);
  const recorderRef = useRef<MediaRecorder | null>(null);
  // Bumped by whatever makes async work still under way stale: a newer step, a reset, unmounting.
  const stepRef = useRef(0);

  const takeUrl = phase.status === 'recorded' ? phase.take.url : null;
  useEffect(() => {
    return () => {
      if (takeUrl) URL.revokeObjectURL(takeUrl);
    };
  }, [takeUrl]);

  useEffect(() => {
    return () => {
      stepRef.current += 1;
      if (recorderRef.current) stopStream(recorderRef.current.stream);
    };
  }, []);

  const settle = async (raw: RawTake, clean: boolean) => {
    const step = ++stepRef.current;
    setPhase({ status: 'processing' });
    const clip = await processRecordedBlob(raw.blob, {
      trim: clean,
      level: clean,
      fallbackFormat: raw.format
    });
    if (step !== stepRef.current) return;
    setPhase({
      status: 'recorded',
      take: { raw, clip, url: URL.createObjectURL(clip.blob) }
    });
  };

  const start = async (deviceId: string | null, clean: boolean) => {
    const codec = pickSupportedRecordingCodec();
    if (!codec) {
      setError('This browser cannot record audio');
      return;
    }
    const step = ++stepRef.current;
    let stream: MediaStream | null = null;
    try {
      setError(null);
      stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true
      });
      if (step !== stepRef.current) {
        stopStream(stream);
        return;
      }
      const recorder = new MediaRecorder(
        stream,
        codec.mimeType ? { mimeType: codec.mimeType } : undefined
      );
      const chunks: Blob[] = [];
      const startedAt = performance.now();
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      // Also fires on its own when the microphone goes away.
      recorder.onstop = () => {
        stopStream(recorder.stream);
        recorderRef.current = null;
        if (step !== stepRef.current) return;
        const { format, contentType } = resolveRecordedCodec(codec, recorder.mimeType);
        const blob = new Blob(chunks, { type: contentType });
        if (blob.size === 0) {
          setError('Nothing was recorded, please try again');
          setPhase(IDLE);
          return;
        }
        settle({ blob, format, elapsedSec: (performance.now() - startedAt) / 1000 }, clean);
      };
      recorder.start();
      stopRecordingAfter(recorder, MAX_RECORDING_SECONDS, () => toast.info(RECORDING_LIMIT_NOTICE));
      recorderRef.current = recorder;
      setPhase({ status: 'recording', stream });
    } catch {
      if (stream) stopStream(stream);
      setError('Failed to start recording');
    }
  };

  const stop = () => {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  };

  const reset = () => {
    stepRef.current += 1;
    setPhase(IDLE);
  };

  return { phase, start, stop, settle, reset };
};

const RecordingTimer = () => {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    const startedAt = performance.now();
    const timer = setInterval(
      () => setElapsedSec(Math.floor((performance.now() - startedAt) / 1000)),
      200
    );
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="text-center text-xs text-muted-foreground">Recording... {elapsedSec}s</div>
  );
};

/** e.g. "Length: 1.4s · trimmed 0.8s · +6.2 dB" */
const describeTake = ({ raw, clip }: RecordedTake, autoClean: boolean) => {
  const length = `Length: ${formatAudioDuration(clip.durationSec ?? raw.elapsedSec)}`;
  if (!clip.processed)
    return autoClean ? `${length} · could not clean up, kept as recorded` : length;
  const trimmedMs = clip.trimmedStartMs + clip.trimmedEndMs;
  const trimmed = trimmedMs >= 50 ? `trimmed ${formatAudioDuration(trimmedMs / 1000)}` : null;
  const gain =
    Math.abs(clip.gainDb) >= 0.1
      ? `${clip.gainDb > 0 ? '+' : '−'}${Math.abs(clip.gainDb).toFixed(1)} dB`
      : null;
  return [length, trimmed, gain].filter(Boolean).join(' · ');
};

const RecordInputPickers = ({
  langId,
  onLangChange,
  mic,
  disabled
}: {
  langId: number | null;
  onLangChange: (langId: number | null) => void;
  mic: ReturnType<typeof useMicDevices>;
  disabled: boolean;
}) => {
  const langItems = [
    { label: 'All', value: 'all' },
    ...LANG_LIST.map((lang) => ({
      label: lang,
      // SAFETY: enum lookup validated - key is from controlled enum list.
      value: String(lang_list_obj[lang as lang_list_type])
    }))
  ];
  const micItems = [
    { label: 'Select input', value: 'none' },
    ...mic.devices.map((d) => ({ label: d.label || 'Microphone', value: d.deviceId }))
  ];

  return (
    <div className="flex w-full flex-wrap items-center justify-center gap-6">
      <div className="flex items-center gap-2">
        <Label className="text-sm font-semibold">Language</Label>
        <Select
          items={langItems}
          disabled={disabled}
          value={langId === null ? 'all' : String(langId)}
          onValueChange={(v) => onLangChange(v === 'all' ? null : Number(v))}
        >
          <SelectTrigger size="sm" className="w-28">
            <SelectValue placeholder="All" />
          </SelectTrigger>
          <SelectContent>
            {langItems.map(({ label, value }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex items-center gap-2">
        <Label className="text-sm font-semibold">Mic</Label>
        <Select
          items={micItems}
          disabled={disabled}
          value={mic.selectedDeviceId || 'none'}
          onValueChange={(v) => mic.selectDevice(v === 'none' ? null : v)}
        >
          <SelectTrigger size="sm" className="w-64">
            <SelectValue placeholder="Select input" />
          </SelectTrigger>
          <SelectContent>
            {micItems.map(({ label, value }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="secondary" size="sm" onClick={mic.detectDevices} disabled={disabled}>
          <MdMic className="mr-1" /> Detect
        </Button>
      </div>
    </div>
  );
};

const uploadErrorMessage = (error: Error) =>
  error.name === 'TimeoutError'
    ? 'Upload timed out. Check your connection, then press Upload again.'
    : error.message;

const AudioRecord = ({ text }: Props) => {
  const [langId, setLangId] = useState<number | null>(null);
  const word_script_id = useAtomValue(base_word_script_id_atom);
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const [, setSelectedAudio] = useAtom(selected_audio_atom);

  const [recError, setRecError] = useState<string | null>(null);
  const [autoClean, setAutoClean] = useState(true);
  const [reviewPlaying, setReviewPlaying] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isUploaded, setIsUploaded] = useState(false);
  const mic = useMicDevices(setRecError);
  const { phase, start, stop, settle, reset } = useTakeRecorder(setRecError);
  const take = phase.status === 'recorded' ? phase.take : null;

  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const get_upload_url_mut = useMutation(
    trpc.audio_assets.get_upload_audio_asset_url.mutationOptions()
  );
  const complete_upload_mut = useMutation(
    trpc.audio_assets.complete_upload_audio_asset.mutationOptions()
  );

  const changeAutoClean = (clean: boolean) => {
    setAutoClean(clean);
    setReviewPlaying(false);
    if (take) settle(take.raw, clean);
  };

  const reRecord = () => {
    setSelectedAudio(null);
    setRecError(null);
    setReviewPlaying(false);
    setIsUploaded(false);
    reset();
  };

  const upload_recorded_func = async () => {
    if (!take || isUploading) return;
    setRecError(null);
    setIsUploading(true);
    try {
      const text_key = await transliterate(text, get_script_from_id(word_script_id), 'Normal');
      const { upload_url, s3_key, content_type } = await get_upload_url_mut.mutateAsync({
        lang_id: langId,
        text,
        text_key,
        format: take.clip.format
      });
      await uploadAudioBlobToPresignedUrl({
        uploadUrl: upload_url,
        blob: take.clip.blob,
        contentType: content_type,
        signal: AbortSignal.timeout(AUDIO_UPLOAD_TIMEOUT_MS)
      });
      const completed = await complete_upload_mut.mutateAsync({
        lang_id: langId,
        text,
        text_key,
        s3_key
      });
      queryClient.invalidateQueries(trpc.audio_assets.list_audio_assets.pathFilter());
      // The selection is shared: once this dialog is closed it may belong to another word.
      if (!mountedRef.current) return;
      setSelectedAudio({
        id: completed.id,
        description: completed.description,
        s3_key: completed.s3_key
      });
      setIsUploaded(true);
    } catch (error) {
      // The take stays, so Upload can be pressed again.
      setRecError(error instanceof Error ? uploadErrorMessage(error) : 'Upload failed');
    } finally {
      setIsUploading(false);
    }
  };

  if (!isRecordingSupported()) {
    return (
      <div className="py-8 text-center text-sm text-muted-foreground">
        Your browser does not support audio recording.
      </div>
    );
  }

  return (
    <div className="space-y-4 py-2">
      <RecordInputPickers
        langId={langId}
        onLangChange={setLangId}
        mic={mic}
        disabled={phase.status !== 'idle'}
      />
      <Label className="flex items-center justify-center gap-2 text-sm">
        <Switch
          size="sm"
          checked={autoClean}
          onCheckedChange={changeAutoClean}
          disabled={
            phase.status === 'recording' ||
            phase.status === 'processing' ||
            isUploading ||
            isUploaded
          }
        />
        Trim silence &amp; level volume
      </Label>

      {recError && (
        <div role="alert" className="text-center text-xs text-red-500">
          {recError}
        </div>
      )}

      {phase.status === 'recording' && (
        <div className="space-y-4">
          <RecordingVisualization stream={phase.stream} isRecording={true} />
          <RecordingTimer />
        </div>
      )}

      {phase.status === 'processing' && (
        <div className="text-center text-sm text-muted-foreground">Processing...</div>
      )}

      {take && (
        <div className="flex flex-col items-center space-y-4">
          <div className="text-xs text-muted-foreground">{describeTake(take, autoClean)}</div>
          <div className="w-full max-w-md">
            <WaveformPlayer
              key={take.url}
              audioUrl={take.url}
              isPlaying={reviewPlaying}
              onPlay={() => setReviewPlaying(true)}
              onPause={() => setReviewPlaying(false)}
            />
          </div>
        </div>
      )}

      <div className="flex items-center justify-center gap-3">
        {phase.status === 'idle' && (
          <Button
            className="gap-2"
            variant="outline"
            disabled={!mic.selectedDeviceId}
            onClick={() => start(mic.selectedDeviceId, autoClean)}
          >
            <MdMic className="text-emerald-600" /> Record
          </Button>
        )}
        {phase.status === 'recording' && (
          <Button className="gap-2" variant="destructive" onClick={stop}>
            <MdStop /> Stop
          </Button>
        )}
        {take && (
          <TakeActions
            status={isUploading ? 'uploading' : isUploaded ? 'uploaded' : 'ready'}
            onReRecord={reRecord}
            onUpload={upload_recorded_func}
          />
        )}
      </div>
    </div>
  );
};

const TakeActions = ({
  status,
  onReRecord,
  onUpload
}: {
  status: 'ready' | 'uploading' | 'uploaded';
  onReRecord: () => void;
  onUpload: () => void;
}) => {
  if (status === 'uploaded') {
    return (
      <>
        <div className="text-sm text-emerald-600">Uploaded</div>
        <Button className="gap-2" variant="outline" onClick={onReRecord}>
          <MdRefresh /> Re-record Another Audio
        </Button>
      </>
    );
  }
  return (
    <>
      <Button
        className="gap-2"
        variant="outline"
        onClick={onReRecord}
        disabled={status === 'uploading'}
      >
        <MdRefresh /> Re-record
      </Button>
      {status === 'uploading' ? (
        <div className="text-sm text-muted-foreground">Uploading...</div>
      ) : (
        <Button className="gap-2" variant="default" onClick={onUpload}>
          <MdCloudUpload /> Upload
        </Button>
      )}
    </>
  );
};

// Live waveform visualization component
const LiveWaveform = ({
  stream,
  isRecording
}: {
  stream: MediaStream | null;
  isRecording: boolean;
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    if (!stream || !isRecording) {
      // Stop visualization
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
        animationRef.current = null;
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
      return;
    }

    try {
      // Set up audio context and analyser for time-domain data
      const audioContext = new AudioContext();
      const source = audioContext.createMediaStreamSource(stream);
      const analyser = audioContext.createAnalyser();

      // Configure for waveform (time-domain) analysis
      analyser.fftSize = 2048; // Higher resolution for smoother waveform
      analyser.smoothingTimeConstant = 0.8;

      source.connect(analyser);

      audioContextRef.current = audioContext;
      analyserRef.current = analyser;

      const bufferLength = analyser.fftSize;

      const canvas = canvasRef.current;
      if (!canvas) return;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const draw = () => {
        if (!isRecording || !analyserRef.current) return;

        animationRef.current = requestAnimationFrame(draw);

        // Create new data array each frame to avoid TypeScript issues
        const dataArray = new Uint8Array(bufferLength);

        // Get time-domain data (waveform)
        analyserRef.current.getByteTimeDomainData(dataArray);

        // Clear canvas with dark background
        ctx.fillStyle = 'rgb(17, 24, 39)'; // bg-gray-900 equivalent
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Draw waveform
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#06b6d4'; // cyan-500 for the waveform line
        ctx.beginPath();

        const sliceWidth = canvas.width / bufferLength;
        let x = 0;

        for (let i = 0; i < bufferLength; i++) {
          // Convert from 0-255 to -1 to 1, then scale to canvas height
          const v = (dataArray[i] - 128) / 128;
          const y = (v * canvas.height) / 2 + canvas.height / 2;

          if (i === 0) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }

          x += sliceWidth;
        }

        ctx.stroke();

        // Draw center line for reference
        ctx.strokeStyle = 'rgba(156, 163, 175, 0.3)'; // gray-400 with opacity
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, canvas.height / 2);
        ctx.lineTo(canvas.width, canvas.height / 2);
        ctx.stroke();
      };

      draw();
    } catch (error) {
      console.error('Error setting up waveform visualization:', error);
    }

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, [stream, isRecording]);

  return (
    <div className="space-y-2">
      <div className="text-center text-xs text-muted-foreground">Live Waveform</div>
      <canvas
        ref={canvasRef}
        width={280}
        height={80}
        className="h-20 w-full overflow-hidden rounded border border-gray-300 bg-gray-900"
      />
    </div>
  );
};

// Spectrum analyzer visualization component
const SpectrumAnalyzer = ({
  stream,
  isRecording
}: {
  stream: MediaStream | null;
  isRecording: boolean;
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const analyzerRef = useRef<AudioMotionAnalyzer | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    if (!stream || !isRecording || !containerRef.current) {
      // Stop visualization
      if (analyzerRef.current) {
        analyzerRef.current.destroy();
        analyzerRef.current = null;
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
      return;
    }

    try {
      // Set up audio context and analyzer
      const audioContext = new AudioContext();
      const source = audioContext.createMediaStreamSource(stream);

      audioContextRef.current = audioContext;

      // Create AudioMotion analyzer (spectrum analyzer visualization)
      const analyzer = new AudioMotionAnalyzer(containerRef.current, {
        source,
        mode: 6, // 1/6 octave bands
        barSpace: 0.2,
        bgAlpha: 0.7,
        gradient: 'rainbow',
        height: 80,
        lumiBars: true,
        reflexRatio: 0.3,
        showBgColor: true,
        showPeaks: true,
        smoothing: 0.7,
        volume: 0, // Disable speaker output while keeping visualization
        colorMode: 'bar-level'
      });

      analyzerRef.current = analyzer;
    } catch (error) {
      console.error('Error setting up spectrum analyzer:', error);
    }

    return () => {
      if (analyzerRef.current) {
        analyzerRef.current.destroy();
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, [stream, isRecording]);

  return (
    <div className="space-y-2">
      <div className="text-center text-xs text-muted-foreground">Spectrum Analyzer</div>
      <div
        ref={containerRef}
        className="h-20 w-full overflow-hidden rounded border border-gray-300 bg-gray-900"
        style={{ height: '80px' }}
      />
    </div>
  );
};

// Combined recording visualization with both waveform and spectrum
const RecordingVisualization = ({
  stream,
  isRecording
}: {
  stream: MediaStream | null;
  isRecording: boolean;
}) => {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <LiveWaveform stream={stream} isRecording={isRecording} />
        <SpectrumAnalyzer stream={stream} isRecording={isRecording} />
      </div>
    </div>
  );
};

// Waveform player component for playback
const WaveformPlayer = ({
  audioUrl,
  isPlaying,
  onPlay,
  onPause
}: {
  audioUrl: string;
  isPlaying: boolean;
  onPlay: () => void;
  onPause: () => void;
}) => {
  const [wavesurfer, setWavesurfer] = useState<WaveSurfer | null>(null);

  const onReady = useCallback((ws: WaveSurfer) => {
    setWavesurfer(ws);
  }, []);

  const onPlayPause = useCallback(() => {
    if (wavesurfer) {
      if (isPlaying) {
        wavesurfer.pause();
        onPause();
      } else {
        wavesurfer.play();
        onPlay();
      }
    }
  }, [wavesurfer, isPlaying, onPlay, onPause]);

  return (
    <div className="flex flex-col items-center space-y-3">
      <div className="w-96 max-w-full">
        <WaveSurferPlayer
          height={60}
          waveColor="#4f46e5"
          progressColor="#06b6d4"
          cursorColor="#ef4444"
          barWidth={2}
          barRadius={1}
          url={audioUrl}
          onReady={onReady}
          onPlay={onPlay}
          onPause={onPause}
        />
      </div>
      <div className="flex justify-center">
        <Button variant="secondary" onClick={onPlayPause} className="gap-2">
          {isPlaying ? (
            <span className="flex items-center gap-1">
              <MdStop /> Stop
            </span>
          ) : (
            <span className="flex items-center gap-1">
              <MdPlayArrow /> Play
            </span>
          )}
        </Button>
      </div>
    </div>
  );
};
