/** The dictionary's candidates as the model read them (tab-separated text), split for a table. */
export type DictTable = {
  /** The line above the table: how many words, of how many, and how they were matched */
  caption: string;
  columns: string[];
  rows: string[][];
};

export function parseDictTable(text: string): DictTable {
  const [caption = '', header, ...lines] = text.split('\n');
  return {
    caption,
    columns: header ? header.split('\t') : [],
    rows: lines.filter((line) => line !== '').map((line) => line.split('\t'))
  };
}
