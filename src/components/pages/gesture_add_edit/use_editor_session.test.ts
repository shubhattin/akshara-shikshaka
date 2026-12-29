// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FontFamily } from '~/state/font_families';
import { script_list_obj } from '~/state/lang_list';
import type { GestureVariant } from './AddEditTextGesture';
import { useEditorSession } from './use_editor_session';

const variant = (
  id: number,
  font_family: FontFamily,
  patch: Partial<GestureVariant> = {}
): GestureVariant => ({
  id,
  font_family,
  font_size: 12,
  text_center_offset: [0, 0],
  gestures: [],
  revision: 1,
  is_current: false,
  ...patch
});

type Page = { variants: GestureVariant[]; font?: FontFamily };

const open = (page: Page) =>
  renderHook(
    ({ variants, font }: Page) =>
      useEditorSession({ id: 1, script_id: script_list_obj.Devanagari, variants }, font),
    { initialProps: page }
  );

const sans = (patch?: Partial<GestureVariant>) => variant(1, 'Noto_Sans_Devanagari', patch);
const adobe = (patch?: Partial<GestureVariant>) => variant(2, 'Adobe_Devanagari', patch);

describe('useEditorSession', () => {
  it('opens the font in the URL, else the current one', () => {
    const variants = [sans(), adobe({ is_current: true })];
    expect(open({ variants }).result.current.variant.id).toBe(2);
    expect(open({ variants, font: 'Noto_Sans_Devanagari' }).result.current.variant.id).toBe(1);
    // a font the gesture does not have
    expect(open({ variants, font: 'Nirmala_UI' }).result.current.variant.id).toBe(2);
  });

  it('stays on its variant when another one, or none, becomes current', () => {
    const { result, rerender } = open({ variants: [sans(), adobe({ is_current: true })] });
    rerender({ variants: [sans(), adobe()] });
    expect(result.current.variant.id).toBe(2);
    rerender({ variants: [sans({ is_current: true }), adobe()] });
    expect(result.current.variant.id).toBe(2);
    expect(result.current.key).toBe('2-1');
  });

  it('starts a fresh editor for another font or a newer version', () => {
    const { result, rerender } = open({ variants: [sans(), adobe()] });
    expect(result.current.key).toBe('1-1');
    rerender({ variants: [sans({ revision: 2 }), adobe()] });
    expect(result.current.key).toBe('1-2');
    rerender({ variants: [sans({ revision: 2 }), adobe()], font: 'Adobe_Devanagari' });
    expect(result.current.key).toBe('2-1');
  });

  it('keeps unsaved changes when a newer version loads, until told to restart', () => {
    const { result, rerender } = open({ variants: [sans()] });
    act(() => result.current.onDirtyChange(true));
    rerender({ variants: [sans({ revision: 2 })] });
    expect(result.current.key).toBe('1-1');
    expect(result.current.outdated).toBe(true);
    act(() => result.current.restart());
    expect(result.current.key).toBe('1-2');
    expect(result.current.outdated).toBe(false);
  });

  it('keeps changes made while a save was on its way, without calling them outdated', () => {
    const { result, rerender } = open({ variants: [sans()] });
    act(() => result.current.onDirtyChange(true));
    act(() => result.current.markSaved({ variantId: 1, revision: 2, strokes: 3 }));
    rerender({ variants: [sans({ revision: 2 })] });
    expect(result.current.key).toBe('1-1');
    expect(result.current.outdated).toBe(false);
    // once those are saved too, the editor moves to the saved version
    act(() => result.current.onDirtyChange(false));
    expect(result.current.key).toBe('1-2');
  });

  it('ignores a save of a variant that is no longer open', () => {
    const { result, rerender } = open({ variants: [sans(), adobe()] });
    rerender({ variants: [sans(), adobe()], font: 'Adobe_Devanagari' });
    act(() => result.current.markSaved({ variantId: 1, revision: 9, strokes: 3 }));
    act(() => result.current.onDirtyChange(true));
    rerender({ variants: [sans(), adobe({ revision: 2 })], font: 'Adobe_Devanagari' });
    expect(result.current.outdated).toBe(true);
  });
});
