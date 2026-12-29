import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import {
  batch_reuse_config_schema,
  rankSignDonors,
  signDonorKey,
  type BatchReuseConfig
} from '~/agents/batch';
import {
  formatBatchReuseSummary,
  sanitizeBatchReuseConfig,
  summarizeTransferCounts
} from '~/components/pages/agents/batches/BatchReusePanel';
import {
  computeBatchReusePreview,
  type ReusePreviewDrawnRow,
  type ReusePreviewSelectedRow
} from './batch_reuse';
import { recordingDatabase } from './fake_database';
import { trySignTransferForGesture } from './sign_transfer';

describe('rankSignDonors', () => {
  const donors = [
    { gesture_id: 10, text: 'अं', base: 'अ', font_size: 12 },
    { gesture_id: 40, text: 'कं', base: 'क', font_size: 12 },
    { gesture_id: 80, text: 'चं', base: 'च', font_size: 12 },
    { gesture_id: 90, text: 'तं', base: 'त', font_size: 15 }
  ];

  it('orders by closest font size then lowest gesture id by default', () => {
    const ranked = rankSignDonors(donors, { scriptId: 1, sign: 'ं', targetFontSize: 12 });
    expect(ranked.disabled).toBe(false);
    expect(ranked.ordered.map((d) => d.text)).toEqual(['अं', 'कं', 'चं', 'तं']);
  });

  it('prioritizes the script preferred donor base while preserving fallbacks', () => {
    const config: BatchReuseConfig = {
      reuse_base: true,
      sign_transfer: true,
      preferred_donor_bases: { '1': 'च' }
    };
    const ranked = rankSignDonors(donors, { scriptId: 1, sign: 'ं', targetFontSize: 12, config });
    expect(ranked.disabled).toBe(false);
    expect(ranked.ordered.map((d) => d.text)).toEqual(['चं', 'अं', 'कं', 'तं']);
  });

  it('puts an explicit per-sign donor first, then preferred base, then other donors', () => {
    const config: BatchReuseConfig = {
      reuse_base: true,
      sign_transfer: true,
      preferred_donor_bases: { '1': 'च' },
      sign_donors: { [signDonorKey(1, 'ं')]: 40 }
    };
    const ranked = rankSignDonors(donors, { scriptId: 1, sign: 'ं', targetFontSize: 12, config });
    expect(ranked.disabled).toBe(false);
    expect(ranked.ordered.map((d) => d.text)).toEqual(['कं', 'चं', 'अं', 'तं']);
  });

  it('disables transfer for a sign when its override is null', () => {
    const config: BatchReuseConfig = {
      reuse_base: true,
      sign_transfer: true,
      sign_donors: { [signDonorKey(1, 'ं')]: null }
    };
    const ranked = rankSignDonors(donors, { scriptId: 1, sign: 'ं', targetFontSize: 12, config });
    expect(ranked).toEqual({ disabled: true, ordered: [] });
  });
});

describe('computeBatchReusePreview', () => {
  const drawn: ReusePreviewDrawnRow[] = [
    // Trusted bases & donors
    { id: 1, text: 'अ', script_id: 1, font_size: 12, is_trusted: true },
    { id: 2, text: 'अं', script_id: 1, font_size: 12, is_trusted: true },
    { id: 10, text: 'क', script_id: 1, font_size: 12, is_trusted: true },
    { id: 11, text: 'का', script_id: 1, font_size: 12, is_trusted: true },
    { id: 12, text: 'कं', script_id: 1, font_size: 12, is_trusted: true },
    { id: 20, text: 'च', script_id: 1, font_size: 12, is_trusted: true },
    { id: 21, text: 'चा', script_id: 1, font_size: 12, is_trusted: true },
    { id: 22, text: 'चं', script_id: 1, font_size: 12, is_trusted: true },
    { id: 30, text: 'ग', script_id: 1, font_size: 12, is_trusted: true },
    // Unedited copy base (should count as missing + missing_copied)
    { id: 40, text: 'घ', script_id: 1, font_size: 12, is_trusted: false }
  ];

  const selected: ReusePreviewSelectedRow[] = [
    // Eligible targets on trusted base ग
    { id: 31, text: 'गा', script_id: 1, agent_notes: '', font_size: 12 },
    { id: 32, text: 'गं', script_id: 1, agent_notes: '', font_size: 12 },
    // Skipped: has agent notes
    { id: 33, text: 'गि', script_id: 1, agent_notes: 'Start at top', font_size: 12 },
    // Skipped: previously rejected transfer
    { id: 34, text: 'गी', script_id: 1, agent_notes: '', font_size: 12 },
    // Skipped: base is unedited copy
    { id: 41, text: 'घा', script_id: 1, agent_notes: '', font_size: 12 },
    // Skipped: base is empty and also in this same batch
    { id: 50, text: 'ङ', script_id: 1, agent_notes: '', font_size: 12 },
    { id: 51, text: 'ङा', script_id: 1, agent_notes: '', font_size: 12 }
  ];

  it('reports base coverage, copied/in-batch missing bases, donor bases, and skip breakdown', () => {
    const preview = computeBatchReusePreview({
      selected,
      drawn,
      rejectedTransferIds: new Set([34])
    });

    expect(preview.base).toEqual({
      needs_base: 6,
      with_base: 4,
      missing: ['घ', 'ङ'],
      missing_copied: ['घ'],
      missing_in_batch: ['ङ']
    });

    expect(preview.transfer.signed_selected).toBe(6);
    expect(preview.transfer.eligible_selected).toBe(2);
    expect(preview.transfer.skipped_missing_base).toBe(2);
    expect(preview.transfer.skipped_has_notes).toBe(1);
    expect(preview.transfer.skipped_prior_rejection).toBe(1);

    expect(preview.transfer.scripts).toHaveLength(1);
    const dev = preview.transfer.scripts[0]!;
    expect(dev.script_id).toBe(1);
    // Signs are in series order: ा, ि, ी, ं
    expect(dev.signs.map((s) => s.sign)).toEqual(['ा', 'ि', 'ी', 'ं']);
    // Donors for ा: का before चा; for ं: अं before कं before चं
    expect(dev.signs[0]!.donors.map((d) => d.text)).toEqual(['का', 'चा']);
    expect(dev.signs[3]!.donors.map((d) => d.text)).toEqual(['अं', 'कं', 'चं']);
    // Donor bases sorted by coverage descending, then lowest donor id: क (2/4), च (2/4), अ (1/4)
    expect(dev.donor_bases.map((b) => [b.base, b.covered_signs])).toEqual([
      ['क', 2],
      ['च', 2],
      ['अ', 1]
    ]);
  });

  it('never offers a gesture as a donor for itself when it is the only target for that sign', () => {
    const preview = computeBatchReusePreview({
      selected: [{ id: 11, text: 'का', script_id: 1, agent_notes: '', font_size: 12 }],
      drawn,
      rejectedTransferIds: new Set()
    });
    expect(preview.transfer.scripts[0]!.signs[0]!.donors.map((d) => d.text)).toEqual(['चा']);
  });

  it('excludes self-only targets per target in readiness counts and flags mixed font sizes', () => {
    const preview = computeBatchReusePreview({
      selected: [
        { id: 11, text: 'का', script_id: 1, agent_notes: '', font_size: 10 },
        { id: 31, text: 'गा', script_id: 1, agent_notes: '', font_size: 20 }
      ],
      drawn: [
        { id: 10, text: 'क', script_id: 1, font_size: 12, is_trusted: true },
        { id: 11, text: 'का', script_id: 1, font_size: 12, is_trusted: true },
        { id: 30, text: 'ग', script_id: 1, font_size: 12, is_trusted: true }
      ],
      rejectedTransferIds: new Set()
    });
    const signPreview = preview.transfer.scripts[0]!.signs[0]!;
    expect(signPreview.mixed_font_sizes).toBe(true);
    // Only गा can use का as donor; का itself has no other donor.
    expect(
      summarizeTransferCounts(preview.transfer, { reuse_base: true, sign_transfer: true })
    ).toEqual({
      readyToTransfer: 1,
      skipReasons: ['1 with no saved donor']
    });
  });
});

describe('batch_reuse_config_schema bounds', () => {
  it('rejects invalid keys, NUL characters, and oversized override maps', () => {
    expect(
      batch_reuse_config_schema.safeParse({
        reuse_base: true,
        sign_transfer: true,
        preferred_donor_bases: { '1': 'च' },
        sign_donors: { [signDonorKey(1, 'ं')]: null }
      }).success
    ).toBe(true);
    expect(
      batch_reuse_config_schema.safeParse({
        preferred_donor_bases: { bad: 'च' }
      }).success
    ).toBe(false);
    expect(
      batch_reuse_config_schema.safeParse({
        preferred_donor_bases: { '1': 'च\0' }
      }).success
    ).toBe(false);
    expect(
      batch_reuse_config_schema.safeParse({
        sign_donors: { badkey: 1 }
      }).success
    ).toBe(false);
    const tooManyBases = Object.fromEntries(
      Array.from({ length: 17 }, (_, i) => [String(i + 1), 'क'])
    );
    expect(
      batch_reuse_config_schema.safeParse({ preferred_donor_bases: tooManyBases }).success
    ).toBe(false);
  });
});

describe('trySignTransferForGesture per-sign opt-out', () => {
  it('skips DB queries completely when sign_donors disables that sign with null', async () => {
    const db = recordingDatabase();
    const res = await Effect.runPromise(
      trySignTransferForGesture(
        {
          id: 31,
          uuid: '31313131-3131-4131-8131-313131313131',
          text: 'गं',
          script_id: 1,
          gestures: [],
          agent_notes: '',
          font_family: 'Noto_Sans_Devanagari',
          font_size: 12,
          text_center_offset: [0, 0]
        },
        { reuse_base: true, sign_transfer: true, sign_donors: { [signDonorKey(1, 'ं')]: null } }
      ).pipe(Effect.provide(db.layer))
    );
    expect(res).toBeNull();
    expect(db.queries).toHaveLength(0);
  });
});

describe('sanitizeBatchReuseConfig & formatBatchReuseSummary', () => {
  it('keeps explicit overrides intact when preview is still loading or failed', () => {
    const config: BatchReuseConfig = {
      reuse_base: true,
      sign_transfer: true,
      preferred_donor_bases: { '1': 'च' },
      sign_donors: { [signDonorKey(1, 'ं')]: null }
    };
    expect(sanitizeBatchReuseConfig({ config, reference: 'none', preview: undefined })).toEqual(
      config
    );
  });

  it('prunes overrides that do not belong to the current preview and disables transfer on Reference=saved', () => {
    const preview = computeBatchReusePreview({
      selected: [{ id: 31, text: 'गा', script_id: 1, agent_notes: '', font_size: 12 }],
      drawn: [
        { id: 10, text: 'क', script_id: 1, font_size: 12, is_trusted: true },
        { id: 11, text: 'का', script_id: 1, font_size: 12, is_trusted: true },
        { id: 30, text: 'ग', script_id: 1, font_size: 12, is_trusted: true }
      ],
      rejectedTransferIds: new Set()
    });

    const config: BatchReuseConfig = {
      reuse_base: true,
      sign_transfer: true,
      preferred_donor_bases: { '1': 'क', '99': 'stale' },
      sign_donors: { [signDonorKey(1, 'ा')]: 11, [signDonorKey(1, 'ि')]: 999 }
    };

    expect(sanitizeBatchReuseConfig({ config, reference: 'none', preview })).toEqual({
      reuse_base: true,
      sign_transfer: true,
      preferred_donor_bases: { '1': 'क' },
      sign_donors: { [signDonorKey(1, 'ा')]: 11 }
    });

    expect(sanitizeBatchReuseConfig({ config, reference: 'saved', preview })).toEqual({
      reuse_base: true,
      sign_transfer: false
    });
  });

  it('formats a readable summary for BatchSummary', () => {
    expect(formatBatchReuseSummary(null)).toBeNull();
    expect(formatBatchReuseSummary({ reuse_base: false, sign_transfer: false })).toBe(
      'Base reuse: off · Sign transfer: off'
    );
    expect(
      formatBatchReuseSummary({
        reuse_base: true,
        sign_transfer: true,
        preferred_donor_bases: { '1': 'च' },
        sign_donors: { [signDonorKey(1, 'ं')]: 40, [signDonorKey(1, 'ः')]: null }
      })
    ).toBe('Base reuse: on · Sign transfer: on (prefer च, 1 try-first sign, 1 LLM-only)');
  });
});
