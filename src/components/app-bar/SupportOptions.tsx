'use client';

import Icon from '~/tools/Icon';
import { ContributeIcon } from '../icons';
import { cn } from '~/lib/utils';
import { deferredComponent, usePreloadWhenIdle } from '~/lib/deferred_component';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '~/components/ui/dialog';

// The QR code library and payment logos: most visitors never open this dialog.
const SupportOptionsContent = deferredComponent(
  async () => (await import('./SupportOptionsContent')).SupportOptionsContent
);

const SupportOptions = () => {
  usePreloadWhenIdle(SupportOptionsContent);
  return (
    <Dialog>
      <DialogTrigger>
        <span
          className={cn(
            '-mt-1 rounded-md px-1 py-2 font-semibold outline-hidden select-none hover:bg-gray-200 sm:px-2 dark:hover:bg-gray-700',
            'mr-3 space-x-1.5 sm:mr-3'
          )}
        >
          <Icon src={ContributeIcon} className="text-3xl text-rose-500 dark:text-rose-300" />
          <span className="hidden text-sm font-semibold sm:inline">Support Our Projects</span>
        </span>
      </DialogTrigger>
      <DialogContent className="w-80 bg-slate-200 p-3 dark:bg-gray-900">
        <DialogHeader>
          <DialogTitle>
            <div className="text-center text-lg font-bold text-amber-700 dark:text-orange-400">
              <div>Support Our Projects</div>
              <div className="text-sm">Pay as you wish</div>
            </div>
          </DialogTitle>
        </DialogHeader>
        <SupportOptionsContent fallback={<div className="h-[343px]" />} />
      </DialogContent>
    </Dialog>
  );
};

export default SupportOptions;
