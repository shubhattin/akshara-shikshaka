// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createTRPCClient } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createElement, type FC, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { TRPCProvider } from '~/api/client';
import type { BatchCurrentResult } from '~/api/routers/text_gestures';
import type { AppRouter } from '~/api/trpc_router';
import type { FontFamily } from '~/state/font_families';
import { FontReviewDialog } from './FontReviewDialog';
import { NO_STAGED_FONTS, stageFont, type FontItem } from './font_staging';
import { useFontStaging } from './use_font_staging';

const SANS: FontFamily = 'Noto_Sans_Devanagari';
const ADOBE: FontFamily = 'Adobe_Devanagari';
const SVARA = { id: 1, name: 'Svara' };

const BatchInputSchema = z.object({
  updates: z.array(
    z.object({
      gestureId: z.number(),
      uuid: z.string(),
      variantId: z.number().nullable(),
      expectedCurrentVariantId: z.number().nullable().optional()
    })
  ),
  allowEmpty: z.boolean().optional()
});
type BatchInput = z.infer<typeof BatchInputSchema>;

const gestureItem = (id: number, text: string, adobeStrokes: number): FontItem => ({
  id,
  uuid: `11111111-1111-4111-8111-${String(id).padStart(12, '0')}`,
  text,
  text_key: `k${id}`,
  script_id: 1,
  lesson_order: id,
  variants: [
    { id: id * 10 + 1, font_family: SANS, stroke_count: 4, is_current: true, is_copied: false },
    {
      id: id * 10 + 2,
      font_family: ADOBE,
      stroke_count: adobeStrokes,
      is_current: false,
      is_copied: false
    }
  ]
});

function Harness({ seed }: { seed: (staged: typeof NO_STAGED_FONTS) => typeof NO_STAGED_FONTS }) {
  const staging = useFontStaging();
  if (staging.staged.size === 0 && !staging.canUndo) {
    staging.edit(seed);
  }
  return createElement(FontReviewDialog, {
    open: staging.staged.size > 0,
    onOpenChange: () => {},
    staging,
    onDiscard: () => staging.edit(() => NO_STAGED_FONTS)
  });
}

function renderReview(
  seed: (staged: typeof NO_STAGED_FONTS) => typeof NO_STAGED_FONTS,
  onSave: (input: BatchInput) => Promise<BatchCurrentResult>
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  });
  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            const parsed = BatchInputSchema.parse(op.input);
            void onSave(parsed).then(
              (data) => {
                observer.next({ result: { data } });
                observer.complete();
              },
              (err) => observer.error(err)
            );
          })
    ]
  });
  const TrpcWrapper: FC<{
    trpcClient: typeof trpcClient;
    queryClient: QueryClient;
    children?: ReactNode;
  }> = ({ trpcClient: client, queryClient: qc, children }) =>
    TRPCProvider({ trpcClient: client, queryClient: qc, children });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(TrpcWrapper, { trpcClient, queryClient }, createElement(Harness, { seed }))
    )
  );
}

describe('FontReviewDialog', () => {
  afterEach(() => {
    cleanup();
  });

  it('requires explicit confirmation before hiding gestures as Draft', () => {
    const a = gestureItem(1, 'अ', 4);
    renderReview(
      (s) => stageFont(s, a, null, SVARA),
      vi.fn(async () => ({ ok: true as const, updatedCount: 1, skippedCount: 0 }))
    );

    const apply = screen.getByRole('button', { name: /Apply 1 change/i });
    expect(apply.hasAttribute('disabled')).toBe(true);
    expect(screen.getByText(/hide gestures from learners/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: /Hide 1 gesture from learners/i }));
    expect(apply.hasAttribute('disabled')).toBe(false);
  });

  it('names conflicting glyphs on server rejection and lets the user leave them out', async () => {
    const a = gestureItem(1, 'अ', 4);
    const aa = gestureItem(2, 'आ', 5);
    const onSave = vi.fn(async (): Promise<BatchCurrentResult> => ({
      ok: false,
      reason: 'conflict',
      gestureIds: [1]
    }));

    renderReview((s) => stageFont(stageFont(s, a, ADOBE, SVARA), aa, ADOBE, SVARA), onSave);

    fireEvent.click(screen.getByRole('button', { name: /Apply 2 changes/i }));

    await waitFor(() => {
      expect(screen.getByText(/Nothing was saved: fonts changed elsewhere/i)).toBeTruthy();
    });
    expect(screen.getByText(/Another tab or edit changed/i).textContent).toContain('अ');

    fireEvent.click(screen.getByRole('button', { name: /Leave out changed \(1\)/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Apply 1 change/i })).toBeTruthy();
    });
    expect(screen.queryByText(/Nothing was saved/i)).toBeNull();
  });

  it('passes allowEmpty=true only after the empty-variant opt-in is checked', async () => {
    const e = gestureItem(3, 'इ', 0);
    const onSave = vi.fn(async (): Promise<BatchCurrentResult> => ({
      ok: true,
      updatedCount: 1,
      skippedCount: 0
    }));

    renderReview((s) => stageFont(s, e, ADOBE, SVARA), onSave);

    const apply = screen.getByRole('button', { name: /Apply 1 change/i });
    expect(apply.hasAttribute('disabled')).toBe(true);

    fireEvent.click(
      screen.getByRole('checkbox', { name: /Allow setting empty variant\(s\) as current/i })
    );
    expect(apply.hasAttribute('disabled')).toBe(false);

    fireEvent.click(apply);
    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          allowEmpty: true,
          updates: [
            expect.objectContaining({
              gestureId: 3,
              variantId: 32,
              expectedCurrentVariantId: 31
            })
          ]
        })
      );
    });
  });
});
