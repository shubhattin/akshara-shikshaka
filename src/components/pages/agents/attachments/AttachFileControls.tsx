import { useRef } from 'react';
import { PaperclipIcon } from 'lucide-react';
import { IMAGE_FILE_ACCEPT } from '~/agents/image_attachments';
import { TEXT_FILE_ACCEPT } from '~/agents/text_attachments';
import { InputGroupButton } from '~/components/ui/input-group';
import { Spinner } from '~/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip';
import type { TextAttachments } from './use_text_attachments';

/** The composer's paperclip and its hidden file picker (nothing when attachments are off). */
export function AttachFileButton({ attach }: { attach: TextAttachments }) {
  const inputRef = useRef<HTMLInputElement>(null);
  if (!attach.enabled) return null;
  const images = attach.acceptsImages;
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={images ? `${TEXT_FILE_ACCEPT},${IMAGE_FILE_ACCEPT}` : TEXT_FILE_ACCEPT}
        multiple
        hidden
        onChange={(event) => {
          const picked = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
          event.currentTarget.value = '';
          void attach.attachFiles(picked);
        }}
      />
      <Tooltip>
        <TooltipTrigger
          render={
            <InputGroupButton
              type="button"
              variant="ghost"
              size="icon-sm"
              className="rounded-full text-foreground/80 hover:text-foreground"
              aria-label={images ? 'Attach files or images' : 'Attach text file'}
              disabled={attach.reading}
              onClick={() => inputRef.current?.click()}
            />
          }
        >
          {attach.reading ? <Spinner className="size-3.5" /> : <PaperclipIcon />}
        </TooltipTrigger>
        <TooltipContent>
          {images
            ? 'Attach text files (.txt, .csv, .md, .json…) or images'
            : 'Attach text file (.txt, .csv, .md, .json…)'}
        </TooltipContent>
      </Tooltip>
    </>
  );
}

/** Shown over the composer while files are dragged onto it. */
export function FileDropOverlay({ show, images = false }: { show: boolean; images?: boolean }) {
  if (!show) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-primary/10 backdrop-blur-[1px]">
      <span className="rounded-lg border border-primary/40 bg-background/95 px-3 py-1.5 text-xs font-medium text-primary shadow-sm">
        {images
          ? 'Drop text files or images to attach'
          : 'Drop text files to attach (.txt, .csv, .md, .json…)'}
      </span>
    </div>
  );
}
