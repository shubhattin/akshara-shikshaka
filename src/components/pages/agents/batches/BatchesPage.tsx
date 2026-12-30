import { useSyncExternalStore } from 'react';
import { useStoredValue } from '~/hooks/use_stored_value';
import { ImageBatchList } from '../image_batches/ImageBatchList';
import { WordBatchList } from '../word_batches/WordBatchList';
import { BatchKindTabs } from './BatchKindTabs';
import { batchTabOf, type BatchTab } from './batch_kind';
import { BatchList } from './BatchList';

const TAB_KEY = 'agent_batch_list_kind';
const noopSubscribe = () => () => {};

/** Every batch of one kind. The kind is in the URL; without one, the kind looked at last. */
export function BatchesPage({
  kind,
  onKindChange
}: {
  kind: BatchTab | undefined;
  onKindChange: (kind: BatchTab) => void;
}) {
  const hydrated = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  );
  const [stored, store] = useStoredValue(TAB_KEY);
  // Without ?kind= in the URL, wait for client hydration so a stored Words tab never flashes Gestures.
  if (kind === undefined && !hydrated) return null;
  const tab = batchTabOf(kind, stored);
  const kindTabs = (
    <BatchKindTabs
      value={tab}
      onChange={(next) => {
        store(next);
        onKindChange(next);
      }}
    />
  );
  if (tab === 'words') return <WordBatchList kindTabs={kindTabs} />;
  if (tab === 'images') return <ImageBatchList kindTabs={kindTabs} />;
  return <BatchList kindTabs={kindTabs} />;
}
