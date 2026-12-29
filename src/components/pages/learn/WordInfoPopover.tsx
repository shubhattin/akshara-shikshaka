import { ExternalLink, Info } from 'lucide-react';
import { HiSpeakerWave } from 'react-icons/hi2';
import { MdStop } from 'react-icons/md';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger
} from '~/components/ui/popover';
import { cn } from '~/lib/utils';
import { dictionarySearchUrl } from '~/util/dictionary_link';

type Props = {
  /** The word as stored, which the dictionary is searched for. */
  word: string;
  /** The word in the script being learnt. */
  word_shown: string;
  text_en: string;
  image_url: string | null;
  script_font_class?: string;
  /** Only for words with audio. */
  audio?: { is_playing: boolean; toggle: () => void };
};

/**
 * The meaning of an example word, as a button that opens its large picture, full meaning, sound and
 * dictionary link.
 */
export function WordInfoPopover({
  word,
  word_shown,
  text_en,
  image_url,
  script_font_class,
  audio
}: Props) {
  const dictionary_url = dictionarySearchUrl(word);

  return (
    <Popover>
      <PopoverTrigger
        aria-label={`${text_en}: more about ${word_shown}`}
        // the tap area reaches down over the picture, as the line itself is short
        className="relative flex h-5 max-w-full items-center justify-center gap-1 rounded-sm px-1 text-xs text-muted-foreground transition-colors outline-none after:absolute after:-inset-x-1 after:top-0 after:-bottom-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="min-w-0 truncate">{text_en}</span>
        <Info className="size-3.5 shrink-0" />
      </PopoverTrigger>
      <PopoverContent className="w-60 p-3">
        {image_url ? (
          <img
            src={image_url}
            alt=""
            onError={(e) => {
              e.currentTarget.hidden = true;
            }}
            className="aspect-square w-full rounded-md object-contain"
          />
        ) : null}
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <PopoverTitle className={cn('text-xl font-semibold', script_font_class)}>
              {word_shown}
            </PopoverTitle>
            {audio ? (
              <button
                type="button"
                aria-label={`${audio.is_playing ? 'Stop' : 'Play'} pronunciation of ${word_shown}`}
                onClick={audio.toggle}
                className="inline-flex size-7 items-center justify-center rounded-full bg-amber-500/10 text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-400"
              >
                {audio.is_playing ? (
                  <MdStop className="size-4" />
                ) : (
                  <HiSpeakerWave className="size-4" />
                )}
              </button>
            ) : null}
          </div>
          <PopoverDescription className="text-sm wrap-break-word text-foreground">
            {text_en}
          </PopoverDescription>
        </div>
        {dictionary_url ? (
          <a
            href={dictionary_url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline"
          >
            Open in dictionary
            <ExternalLink className="size-3.5" />
          </a>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
