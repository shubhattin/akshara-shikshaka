import { MicIcon, MicOffIcon } from 'lucide-react';
import { Button } from '~/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { Spinner } from '~/components/ui/spinner';
import type { MicControl, MicState } from './use_mic_stream';

function MicStatus({ status }: { status: MicState['status'] }) {
  if (status === 'ready') {
    return (
      <span className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
        <span className="size-2 rounded-full bg-emerald-500" aria-hidden />
        Mic ready
      </span>
    );
  }
  if (status === 'muted') {
    return (
      <span
        title="Your device silenced the microphone; the next recording opens it again"
        className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400"
      >
        <span className="size-2 rounded-full bg-amber-500" aria-hidden />
        Mic muted
      </span>
    );
  }
  if (status === 'connecting') {
    return (
      <span className="flex items-center gap-1.5">
        <Spinner className="size-3" />
        Connecting mic…
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-muted-foreground">
      <span className="size-2 rounded-full border border-muted-foreground/60" aria-hidden />
      Mic off
    </span>
  );
}

/** Whether the microphone is open, which one it is, and closing it. */
export function MicBar({ mic, disabled }: { mic: MicControl; disabled: boolean }) {
  const { state, devices } = mic;
  const options = devices.map(({ deviceId, label }, index) => ({
    value: deviceId,
    label: label || `Microphone ${index + 1}`
  }));
  const isOn = state.status === 'ready';
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span role="status" className="text-xs font-medium">
        <MicStatus status={state.status} />
      </span>
      {options.length > 0 ? (
        <Select
          items={options}
          value={options.some(({ value }) => value === mic.deviceId) ? mic.deviceId : null}
          disabled={disabled || state.status === 'connecting'}
          onValueChange={(next) => {
            if (next) mic.selectDevice(next);
          }}
        >
          <SelectTrigger size="sm" aria-label="Microphone" className="max-w-52 min-w-0">
            <SelectValue placeholder="Choose a microphone" />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false} className="w-auto max-w-[90vw]">
            {options.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {isOn ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={disabled}
          title="Close the microphone; the next recording opens it again"
          onClick={mic.release}
        >
          <MicOffIcon aria-hidden />
          Release mic
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          disabled={disabled || state.status === 'connecting'}
          onClick={() => void mic.connect()}
        >
          <MicIcon aria-hidden />
          Connect mic
        </Button>
      )}
    </div>
  );
}
