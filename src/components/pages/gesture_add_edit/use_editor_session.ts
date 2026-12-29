import { useCallback, useRef, useState } from 'react';
import type { FontFamily } from '~/state/font_families';
import { pickDisplayVariant } from '~/state/font_scripts';
import type { GestureEditData, GestureSave } from './AddEditTextGesture';

type EditorSession = {
  variantId: number;
  /** The loaded version the editor started from */
  revision: number;
  /** The version its changes are based on: newer than `revision` after a save */
  held: number;
  /** How many `restart`s it has taken into account */
  restarts: number;
};

/**
 * Which variant, and which version of it, the editor works on: the one in `font` (from the URL),
 * else the one it already shows, else the gesture's display variant. Another font, or a newer
 * version (saved here, in the agent panel or elsewhere), starts a fresh editor; but a newer
 * version waits while there are unsaved changes, so reloading the page's data never loses them.
 */
export function useEditorSession(
  { id, variants, script_id }: Pick<GestureEditData, 'id' | 'variants' | 'script_id'>,
  font: FontFamily | undefined
) {
  const [dirty, setDirty] = useState(false);
  const dirtyRef = useRef(false);
  const onDirtyChange = useCallback((value: boolean) => {
    dirtyRef.current = value;
    setDirty(value);
  }, []);
  const [stored, setStored] = useState<EditorSession | null>(null);
  const [restarts, setRestarts] = useState(0);
  /** Take the loaded version, dropping unsaved changes to an older one. */
  const restart = useCallback(() => setRestarts((n) => n + 1), []);

  const variant =
    variants.find((v) => v.font_family === font) ??
    variants.find((v) => v.id === stored?.variantId) ??
    pickDisplayVariant(variants, script_id);
  // a gesture is created with a variant, and its last one can't be deleted
  if (!variant) throw new Error(`Gesture ${id} has no font variants`);

  const outOfDate =
    !stored ||
    stored.variantId !== variant.id ||
    (stored.revision !== variant.revision && (!dirty || stored.restarts !== restarts));
  const session = outOfDate
    ? { variantId: variant.id, revision: variant.revision, held: variant.revision, restarts }
    : stored;
  if (outOfDate) setStored(session);

  return {
    variant,
    key: `${session.variantId}-${session.revision}`,
    dirty,
    /** `dirty` as of now, for callbacks that waited on something */
    isDirty: () => dirtyRef.current,
    onDirtyChange,
    /** A newer version than the one being changed here was saved elsewhere */
    outdated: dirty && variant.revision > session.held,
    markSaved: (save: GestureSave) =>
      setStored((prev) =>
        prev?.variantId === save.variantId ? { ...prev, held: save.revision } : prev
      ),
    restart
  };
}
