import { useMemo, useReducer } from 'react';
import {
  EMPTY_HISTORY,
  stagingReducer,
  type FontCategory,
  type FontItem,
  type StagedFonts
} from './font_staging';

/** The staged font changes of the gestures page, with undo and redo. The actions are stable. */
export function useFontStaging() {
  const [history, dispatch] = useReducer(stagingReducer, EMPTY_HISTORY);
  const actions = useMemo(
    () => ({
      edit: (edit: (staged: StagedFonts) => StagedFonts) => dispatch({ type: 'edit', edit }),
      undo: () => dispatch({ type: 'undo' }),
      redo: () => dispatch({ type: 'redo' }),
      reset: () => dispatch({ type: 'reset' }),
      /** A category was (re)loaded: bring the staged changes up to date with it */
      sync: (items: readonly FontItem[], category: FontCategory) =>
        dispatch({ type: 'sync', items, category })
    }),
    []
  );
  return {
    staged: history.present,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    ...actions
  };
}

export type FontStaging = ReturnType<typeof useFontStaging>;
