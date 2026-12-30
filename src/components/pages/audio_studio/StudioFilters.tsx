import { useState } from 'react';
import { SlidersHorizontalIcon } from 'lucide-react';
import type { CategoryFilter } from '~/agents/gesture_review';
import { LipiSearchInput, type LipiTyping } from '~/components/LipiSearchInput';
import { Button } from '~/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '~/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '~/components/ui/tabs';
import { cn } from '~/lib/utils';
import type { ItemFilters, KindFilter, StatusFilter, categoryOptions } from './audio_studio_state';

const KINDS = [
  { value: 'all', label: 'All' },
  { value: 'word', label: 'Words' },
  { value: 'lesson', label: 'Varṇas' }
] as const satisfies readonly { value: KindFilter; label: string }[];

export type StatusOption = { value: StatusFilter; label: string; count: number };

function Choice<Value extends string>({
  label,
  options,
  value,
  disabled,
  onChange
}: {
  label: string;
  options: readonly { value: Value; label: string; count?: number }[];
  value: Value;
  disabled: boolean;
  onChange: (value: Value) => void;
}) {
  return (
    <Tabs
      value={value}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next);
        if (option) onChange(option.value);
      }}
      className="min-w-0 max-sm:w-full"
    >
      <TabsList aria-label={label} className="max-sm:w-full">
        {options.map((option) => (
          <TabsTrigger key={option.value} value={option.value} disabled={disabled} className="px-2">
            {option.label}
            {option.count === undefined ? null : (
              <span className="text-xs text-muted-foreground tabular-nums">{option.count}</span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}

function CategorySelect({
  categories,
  value,
  disabled,
  onChange
}: {
  categories: ReturnType<typeof categoryOptions>;
  value: CategoryFilter;
  disabled: boolean;
  onChange: (value: CategoryFilter) => void;
}) {
  return (
    <Select<CategoryFilter>
      items={categories.map((category) => ({ value: category.value, label: category.label }))}
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger aria-label="Category" className="w-48 max-sm:w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} className="w-auto max-w-[90vw]">
        {categories.map((category) => (
          <SelectItem key={category.value} value={category.value}>
            {category.label}
            <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
              {category.missing > 0 ? `${category.missing} missing` : 'complete'}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Which items are listed: the same bar over the recording queue and the review list. */
export function StudioFilters({
  query,
  typing,
  onQueryChange,
  filters,
  categories,
  onFiltersChange,
  status,
  statuses,
  onStatusChange,
  disabled = false
}: {
  query: string;
  typing: LipiTyping;
  onQueryChange: (query: string) => void;
  filters: ItemFilters;
  categories: ReturnType<typeof categoryOptions>;
  onFiltersChange: (filters: ItemFilters) => void;
  status: StatusFilter;
  statuses: readonly StatusOption[];
  onStatusChange: (status: StatusFilter) => void;
  disabled?: boolean;
}) {
  // phones only: there the filters would push everything else off the screen
  const [open, setOpen] = useState(false);
  const active = Number(filters.category !== 'all') + Number(filters.kind !== 'all');
  return (
    <div role="search" className="flex flex-wrap items-center gap-2">
      <LipiSearchInput
        value={query}
        onChange={onQueryChange}
        typing={typing}
        placeholder="Search (कमल, kamala, lotus…)"
        className="min-w-0 flex-1 sm:min-w-64"
      />
      <Button
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="sm:hidden"
      >
        <SlidersHorizontalIcon aria-hidden />
        Filters{active > 0 ? ` · ${active}` : ''}
      </Button>
      <div
        className={cn(
          'flex flex-wrap items-center gap-2 max-sm:w-full sm:contents',
          !open && 'max-sm:hidden'
        )}
      >
        <CategorySelect
          categories={categories}
          value={filters.category}
          disabled={disabled}
          onChange={(category) => onFiltersChange({ ...filters, category })}
        />
        <Choice
          label="Kind"
          options={KINDS}
          value={filters.kind}
          disabled={disabled}
          onChange={(kind) => onFiltersChange({ ...filters, kind })}
        />
        <Choice
          label="Audio status"
          options={statuses}
          value={status}
          disabled={disabled}
          onChange={onStatusChange}
        />
      </div>
    </div>
  );
}
