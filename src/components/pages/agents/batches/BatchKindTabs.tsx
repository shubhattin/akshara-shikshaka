import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { BATCH_TABS, parseBatchTab, type BatchTab } from './batch_kind';

/** Which kind of batches the page lists. */
export function BatchKindTabs({
  value,
  onChange
}: {
  value: BatchTab;
  onChange: (tab: BatchTab) => void;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const tab = parseBatchTab(next);
        if (tab) onChange(tab);
      }}
    >
      <TabsList aria-label="Kind of batch">
        {BATCH_TABS.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} className="px-2.5">
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
