import { describe, expect, it } from 'vitest';
import { rankSignDonors, signDonorKey, type BatchReuseConfig } from '~/agents/batch';
import {
  formatBatchReuseSummary,
  sanitizeBatchReuseConfig
} from '~/components/pages/agents/batches/BatchReusePanel';
import {
  computeBatchReusePreview,
  type ReusePreviewDrawnRow,
  type ReusePreviewSelectedRow
} from './batch_reuse';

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
});

describe('sanitizeBatchReuseConfig & formatBatchReuseSummary', () => {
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
    ).toBe('Base reuse: on · Sign transfer: on (prefer च, 1 pinned sign, 1 LLM-only)');
  });
});
