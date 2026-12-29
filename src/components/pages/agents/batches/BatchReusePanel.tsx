import { RotateCcwIcon, SparklesIcon, TriangleAlertIcon, ZapIcon } from 'lucide-react';
import {
  DEFAULT_BATCH_PROMPT,
  normalizeBatchReuseConfig,
  rankSignDonors,
  signDonorKey,
  type BatchReference,
  type BatchReuseConfig
} from '~/agents/batch';
import type {
  BatchReusePreview,
  ScriptSignPreview,
  ScriptTransferPreview
} from '~/agents/server/batch_reuse';
import { Button } from '~/components/ui/button';
import { Label } from '~/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { Skeleton } from '~/components/ui/skeleton';
import { Switch } from '~/components/ui/switch';
import { cn } from '~/lib/utils';
import type { FontFamily } from '~/state/font_families';
import { get_script_from_id } from '~/state/lang_list';
import { FontPill } from '../gesture_hub/FontPill';
import { signLabel } from './review_groups';

const AUTO_VALUE = '__auto__';
const NONE_VALUE = '__none__';

const scriptName = (id: number) => get_script_from_id(id) ?? String(id);

/**
 * Strip overrides that no longer apply to the current selection/font before submitting `create_batch`.
 * When `preview` is unavailable (still loading or errored), keep the admin's explicit overrides
 * intact so they are never silently dropped — runtime ignores donors that do not apply.
 */
export function sanitizeBatchReuseConfig(input: {
  config: BatchReuseConfig;
  reference: BatchReference;
  preview: BatchReusePreview | undefined;
}): BatchReuseConfig {
  const { config, reference, preview } = input;
  const signTransfer = reference === 'none' && config.sign_transfer;
  const out: BatchReuseConfig = {
    reuse_base: config.reuse_base,
    sign_transfer: signTransfer
  };
  if (!signTransfer) return out;
  if (!preview) {
    return normalizeBatchReuseConfig({ ...config, sign_transfer: true });
  }

  const preferredBases: Record<string, string> = {};
  const signDonors: Record<string, number | null> = {};

  for (const script of preview.transfer.scripts) {
    const scriptKey = String(script.script_id);
    const chosenBase = config.preferred_donor_bases?.[scriptKey];
    if (chosenBase && script.donor_bases.some((b) => b.base === chosenBase)) {
      preferredBases[scriptKey] = chosenBase;
    }
    for (const sign of script.signs) {
      const key = signDonorKey(script.script_id, sign.sign);
      const override = config.sign_donors?.[key];
      if (override === null) {
        signDonors[key] = null;
      } else if (override !== undefined && sign.donors.some((d) => d.gesture_id === override)) {
        signDonors[key] = override;
      }
    }
  }

  if (Object.keys(preferredBases).length > 0) out.preferred_donor_bases = preferredBases;
  if (Object.keys(signDonors).length > 0) out.sign_donors = signDonors;
  return out;
}

/** One-line summary of a batch's stored reuse settings, for the BatchPage header card. */
export function formatBatchReuseSummary(
  config: BatchReuseConfig | null | undefined
): string | null {
  if (!config) return null;
  const basePart = config.reuse_base ? 'Base reuse: on' : 'Base reuse: off';
  if (!config.sign_transfer) return `${basePart} · Sign transfer: off`;
  const parts: string[] = [];
  const baseEntries = Object.entries(config.preferred_donor_bases ?? {});
  if (baseEntries.length > 0) {
    const formatted =
      baseEntries.length === 1
        ? baseEntries[0]![1]
        : baseEntries.map(([sid, base]) => `${scriptName(Number(sid))}: ${base}`).join(', ');
    parts.push(`prefer ${formatted}`);
  }
  const overrideEntries = Object.entries(config.sign_donors ?? {});
  if (overrideEntries.length > 0) {
    const disabled = overrideEntries.filter(([, v]) => v === null).length;
    const preferred = overrideEntries.length - disabled;
    if (preferred > 0) parts.push(`${preferred} try-first ${preferred === 1 ? 'sign' : 'signs'}`);
    if (disabled > 0) parts.push(`${disabled} LLM-only`);
  }
  const detail = parts.length > 0 ? ` (${parts.join(', ')})` : '';
  return `${basePart} · Sign transfer: on${detail}`;
}

function signChipTooltip(input: {
  label: string;
  disabled: boolean;
  primaryText: string | undefined;
  sizeVaries: boolean;
  hasFallbacks: boolean;
}): string {
  const { label, disabled, primaryText, sizeVaries, hasFallbacks } = input;
  if (disabled) return `${label}: sign transfer disabled (will use LLM)`;
  const verb = sizeVaries ? 'typically tries' : 'tries';
  const sizeNote = sizeVaries ? ' (varies by target font size)' : '';
  const fallbackNote = hasFallbacks
    ? ', then other same-font donors (up to 3 extractable) before LLM'
    : ' (falls back to LLM if geometry does not fit)';
  return `${label}: ${verb} ${primaryText} first${sizeNote}${fallbackNote}`;
}

function SignDonorChip({
  scriptId,
  signPreview,
  config,
  onChange
}: {
  scriptId: number;
  signPreview: ScriptSignPreview;
  config: BatchReuseConfig;
  onChange: (value: number | null | undefined) => void;
}) {
  const key = signDonorKey(scriptId, signPreview.sign);
  const override = config.sign_donors?.[key];
  const label = signLabel(signPreview.sign);

  if (signPreview.donors.length === 0) {
    return (
      <span
        title={`No saved same-font donor for ${label} yet — will use the LLM`}
        className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed border-border/70 px-2 text-xs text-muted-foreground"
      >
        <span className="text-sm leading-none">{label}</span>
        <span className="text-[11px]">LLM</span>
      </span>
    );
  }

  // What Auto (respecting preferred_donor_bases, without this sign's explicit override) would pick
  const autoRanked = rankSignDonors(signPreview.donors, {
    scriptId,
    sign: signPreview.sign,
    targetFontSize: signPreview.target_font_size,
    config: { ...config, sign_donors: undefined }
  });
  const autoPrimary = autoRanked.ordered[0]!;

  const activeRanked = rankSignDonors(signPreview.donors, {
    scriptId,
    sign: signPreview.sign,
    targetFontSize: signPreview.target_font_size,
    config
  });
  const activePrimary = activeRanked.ordered[0];

  // Guard against stale numeric overrides after switching fonts/selections so raw ids never render.
  const validOverride =
    override === null
      ? null
      : override !== undefined && signPreview.donors.some((d) => d.gesture_id === override)
        ? override
        : undefined;

  const selectValue =
    validOverride === null
      ? NONE_VALUE
      : validOverride !== undefined
        ? String(validOverride)
        : AUTO_VALUE;

  const isExplicit = validOverride !== undefined;
  const preferredBaseSet = Boolean(config.preferred_donor_bases?.[String(scriptId)]);
  const tooltip = signChipTooltip({
    label,
    disabled: activeRanked.disabled,
    primaryText: activePrimary?.text,
    sizeVaries: signPreview.mixed_font_sizes && !isExplicit && !preferredBaseSet,
    hasFallbacks: activeRanked.ordered.length > 1
  });

  const items = [
    { value: AUTO_VALUE, label: `${label} ← ${autoPrimary.text}` },
    ...signPreview.donors.map((d) => ({
      value: String(d.gesture_id),
      label: `${label} ← ${d.text}`
    })),
    { value: NONE_VALUE, label: `${label} · LLM` }
  ];

  return (
    <Select
      items={items}
      value={selectValue}
      onValueChange={(next) => {
        if (next === null || next === AUTO_VALUE) onChange(undefined);
        else if (next === NONE_VALUE) onChange(null);
        else {
          const parsed = Number(next);
          if (Number.isInteger(parsed) && parsed > 0) onChange(parsed);
        }
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={`Donor for ${label}${isExplicit ? ' (custom)' : ''}`}
        title={tooltip}
        className={cn(
          'h-7 w-auto min-w-0 gap-1 rounded-md px-2 text-xs',
          validOverride === null
            ? 'border-border/70 text-muted-foreground'
            : isExplicit
              ? 'border-primary/60 bg-primary/8 font-medium text-foreground'
              : 'border-emerald-500/40 bg-emerald-500/5 text-foreground'
        )}
      >
        {isExplicit && validOverride !== null ? (
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
        ) : null}
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={AUTO_VALUE}>
          <span className="flex w-full items-center justify-between gap-3">
            <span>Auto ({autoPrimary.text})</span>
            <span className="text-[11px] text-muted-foreground">default</span>
          </span>
        </SelectItem>
        {signPreview.donors.map((donor) => (
          <SelectItem key={donor.gesture_id} value={String(donor.gesture_id)}>
            <span className="flex w-full items-center justify-between gap-3">
              <span className="text-sm leading-none">{donor.text}</span>
              <span className="text-[11px] text-muted-foreground">from {donor.base}</span>
            </span>
          </SelectItem>
        ))}
        <SelectItem value={NONE_VALUE}>
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <SparklesIcon className="size-3" />
            None (use LLM)
          </span>
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

function ScriptDonorControls({
  script,
  multiScript,
  config,
  onChange
}: {
  script: ScriptTransferPreview;
  multiScript: boolean;
  config: BatchReuseConfig;
  onChange: (next: BatchReuseConfig) => void;
}) {
  const scriptKey = String(script.script_id);
  const rawPreferredBase = config.preferred_donor_bases?.[scriptKey];
  // Guard against stale preferred bases when switching fonts/selections.
  const preferredBase =
    rawPreferredBase && script.donor_bases.some((b) => b.base === rawPreferredBase)
      ? rawPreferredBase
      : AUTO_VALUE;

  const baseItems = [
    { value: AUTO_VALUE, label: 'Auto (closest size / earliest)' },
    ...script.donor_bases.map((b) => ({
      value: b.base,
      label: `${b.base} (${b.covered_signs}/${b.total_signs} signs)`
    }))
  ];

  const hasScriptOverrides = script.signs.some(
    (s) => config.sign_donors?.[signDonorKey(script.script_id, s.sign)] !== undefined
  );

  const setPreferredBase = (next: string | null) => {
    const nextBases = { ...config.preferred_donor_bases };
    if (!next || next === AUTO_VALUE) delete nextBases[scriptKey];
    else nextBases[scriptKey] = next;
    onChange({ ...config, preferred_donor_bases: nextBases });
  };

  const setSignDonor = (sign: string, value: number | null | undefined) => {
    const key = signDonorKey(script.script_id, sign);
    const nextDonors = { ...config.sign_donors };
    if (value === undefined) delete nextDonors[key];
    else nextDonors[key] = value;
    onChange({ ...config, sign_donors: nextDonors });
  };

  const clearOverrides = () => {
    const nextDonors = { ...config.sign_donors };
    for (const s of script.signs) {
      delete nextDonors[signDonorKey(script.script_id, s.sign)];
    }
    onChange({ ...config, sign_donors: nextDonors });
  };

  return (
    <div className="flex flex-col gap-2">
      {multiScript ? (
        <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          {scriptName(script.script_id)}
        </p>
      ) : null}

      {script.donor_bases.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs text-muted-foreground">Prefer donor from</Label>
          <Select items={baseItems} value={preferredBase} onValueChange={setPreferredBase}>
            <SelectTrigger
              size="sm"
              aria-label={
                multiScript
                  ? `Prefer donor from (${scriptName(script.script_id)})`
                  : 'Prefer donor from'
              }
              className="h-7 min-w-44 text-xs"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={AUTO_VALUE}>Auto (closest size / earliest)</SelectItem>
              {script.donor_bases.map((b) => (
                <SelectItem key={b.base} value={b.base}>
                  <span className="flex w-full items-center justify-between gap-3">
                    <span>
                      <strong className="text-sm font-medium">{b.base}</strong>{' '}
                      <span className="text-xs text-muted-foreground">
                        ({b.donor_texts.slice(0, 4).join(' ')}
                        {b.donor_texts.length > 4 ? '…' : ''})
                      </span>
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {b.covered_signs}/{b.total_signs}
                    </span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {hasScriptOverrides ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={clearOverrides}
              className="ml-auto h-6 px-1.5 text-[11px] text-muted-foreground"
            >
              <RotateCcwIcon className="size-3" />
              Reset signs
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5">
        {script.signs.map((s) => (
          <SignDonorChip
            key={s.sign}
            scriptId={script.script_id}
            signPreview={s}
            config={config}
            onChange={(value) => setSignDonor(s.sign, value)}
          />
        ))}
      </div>
    </div>
  );
}

function BaseReuseSection({
  base,
  enabled,
  onToggle
}: {
  base: BatchReusePreview['base'];
  enabled: boolean;
  onToggle: (checked: boolean) => void;
}) {
  if (base.needs_base === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex cursor-pointer items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">Reuse base strokes (का on क)</span>
        <Switch
          size="sm"
          checked={enabled}
          onCheckedChange={onToggle}
          aria-label="Reuse base strokes"
        />
      </label>
      {enabled ? (
        <div
          className={cn(
            'flex flex-col gap-1 rounded-md px-2.5 py-1.5 text-xs',
            base.with_base === base.needs_base
              ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
          )}
        >
          <p>
            {base.with_base} of {base.needs_base} akṣaras will reuse their saved base strokes.
            {base.missing.length > 0 ? (
              <>
                {' '}
                Missing:{' '}
                <span className="font-medium">
                  {base.missing.slice(0, 12).join(' ')}
                  {base.missing.length > 12 ? ` +${base.missing.length - 12}` : ''}
                </span>
              </>
            ) : null}
          </p>
          {base.missing_copied.length > 0 ? (
            <p className="text-[11px] opacity-90">
              Unverified font copies (save in editor to trust):{' '}
              <span className="font-medium">{base.missing_copied.slice(0, 10).join(' ')}</span>
            </p>
          ) : null}
          {base.missing_in_batch.length > 0 ? (
            <p className="text-[11px] opacity-90">
              Selected in this batch (must be accepted first before reuse):{' '}
              <span className="font-medium">{base.missing_in_batch.slice(0, 10).join(' ')}</span>
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Off — LLM runs will trace every gesture from its glyph alone.
        </p>
      )}
    </div>
  );
}

export function summarizeTransferCounts(
  transfer: BatchReusePreview['transfer'],
  config: BatchReuseConfig
) {
  let readyToTransfer = 0;
  let noDonorCount = 0;
  let disabledBySignCount = 0;
  for (const script of transfer.scripts) {
    for (const s of script.signs) {
      if (s.eligible_ids.length === 0) continue;
      const ranked = rankSignDonors(s.donors, {
        scriptId: script.script_id,
        sign: s.sign,
        targetFontSize: s.target_font_size,
        config
      });
      if (ranked.disabled) {
        disabledBySignCount += s.eligible_ids.length;
        continue;
      }
      // Count per target excluding self, matching runtime `ne(text_gestures.id, target.id)`.
      for (const targetId of s.eligible_ids) {
        if (ranked.ordered.some((donor) => donor.gesture_id !== targetId)) readyToTransfer++;
        else noDonorCount++;
      }
    }
  }
  const skipReasons: string[] = [];
  if (transfer.skipped_missing_base > 0)
    skipReasons.push(`${transfer.skipped_missing_base} missing base`);
  if (transfer.skipped_has_notes > 0) skipReasons.push(`${transfer.skipped_has_notes} with notes`);
  if (transfer.skipped_prior_rejection > 0)
    skipReasons.push(`${transfer.skipped_prior_rejection} previously rejected`);
  if (noDonorCount > 0) skipReasons.push(`${noDonorCount} with no saved donor`);
  if (disabledBySignCount > 0) skipReasons.push(`${disabledBySignCount} set to LLM`);
  return { readyToTransfer, skipReasons };
}

function SignTransferSection({
  transfer,
  reference,
  prompt,
  config,
  onChange
}: {
  transfer: BatchReusePreview['transfer'];
  reference: BatchReference;
  prompt: string;
  config: BatchReuseConfig;
  onChange: (next: BatchReuseConfig) => void;
}) {
  if (transfer.signed_selected === 0) return null;
  const referenceBlocksTransfer = reference !== 'none';
  const transferActive = !referenceBlocksTransfer && config.sign_transfer;
  const customPrompt = prompt.trim() !== DEFAULT_BATCH_PROMPT.trim();
  const { readyToTransfer, skipReasons } = summarizeTransferCounts(transfer, config);

  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
      <label
        className={cn(
          'flex items-center justify-between gap-2 text-xs',
          referenceBlocksTransfer ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'
        )}
      >
        <span className="inline-flex items-center gap-1 font-medium text-foreground">
          <ZapIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
          Zero-LLM sign transfer
        </span>
        <Switch
          size="sm"
          checked={transferActive}
          disabled={referenceBlocksTransfer}
          onCheckedChange={(checked) => onChange({ ...config, sign_transfer: checked })}
          aria-label="Zero-LLM sign transfer"
        />
      </label>

      {referenceBlocksTransfer ? (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          Disabled while Reference is “Current strokes” (the LLM critiques saved strokes).
        </p>
      ) : !config.sign_transfer ? (
        <p className="text-xs text-muted-foreground">
          Off — all gestures will run through the LLM.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            <strong className="text-foreground tabular-nums">{readyToTransfer}</strong> of{' '}
            <span className="tabular-nums">{transfer.signed_selected}</span> signed akṣaras can try
            zero-LLM transfer first (falls back to other donors, then LLM if geometry doesn’t fit).
          </p>

          {skipReasons.length > 0 ? (
            <p className="text-[11px] text-muted-foreground">
              Straight to LLM: {skipReasons.join(' · ')}.
            </p>
          ) : null}

          {customPrompt ? (
            <p className="flex items-start gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/8 px-2 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
              <TriangleAlertIcon className="size-3.5 shrink-0 translate-y-px" />
              <span>
                Custom prompt active: eligible items will still try zero-LLM sign transfer first;
                your prompt applies to items that run through the LLM. Toggle off above to run
                everything through the LLM.
              </span>
            </p>
          ) : null}

          <div className="flex flex-col gap-2.5">
            {transfer.scripts.map((script) => (
              <ScriptDonorControls
                key={script.script_id}
                script={script}
                multiScript={transfer.scripts.length > 1}
                config={config}
                onChange={onChange}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Transparent Gesture Part Reuse panel in `StartBatchDialog`:
 * - Explains and controls same-font base-stroke reuse (का on क)
 * - Shows exact zero-LLM sign-transfer donors per sign, lets admins prefer a donor base/series
 *   (e.g. क, च, त) or pin/disable individual signs, and surfaces why any items will skip transfer.
 */
export function BatchReusePanel({
  font,
  preview,
  loading,
  error,
  onRetry,
  reference,
  prompt,
  config,
  onChange
}: {
  font: FontFamily | null;
  preview: BatchReusePreview | undefined;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  reference: BatchReference;
  prompt: string;
  config: BatchReuseConfig;
  onChange: (next: BatchReuseConfig) => void;
}) {
  if (!font) return null;
  if (error && !preview) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-amber-800 dark:text-amber-300">
        <span>Could not load part-reuse preview ({error}).</span>
        {onRetry ? (
          <Button type="button" size="xs" variant="outline" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </div>
    );
  }
  if (loading && !preview) {
    return (
      <div className="flex flex-col gap-2 rounded-xl border border-border/70 p-3">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }
  if (!preview || (preview.base.needs_base === 0 && preview.transfer.signed_selected === 0)) {
    return null;
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-muted/20 p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-semibold text-foreground">Gesture part reuse</span>
        <FontPill font={font} short className="text-[10px]" />
        <span className="ml-auto text-[11px] text-muted-foreground">Same font only</span>
      </div>

      <BaseReuseSection
        base={preview.base}
        enabled={config.reuse_base}
        onToggle={(checked) => onChange({ ...config, reuse_base: checked })}
      />

      <SignTransferSection
        transfer={preview.transfer}
        reference={reference}
        prompt={prompt}
        config={config}
        onChange={onChange}
      />
    </section>
  );
}
