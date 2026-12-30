import type { ReactNode } from 'react';
import { BookMarkedIcon, BookOpenTextIcon, BookTextIcon } from 'lucide-react';
import type {
  FindDictWordsOutput,
  LookupDictWordInput,
  LookupDictWordOutput
} from '~/agents/word_creator/schemas';
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle
} from '~/components/ui/trace';
import type { AgentToolPart } from '../chat/message_parts';
import { parseDictTable } from './dict_table';

/** A finished step: one line, opening to its details. */
function StepDetails({
  icon,
  title,
  description,
  failed = false,
  children
}: {
  icon: ReactNode;
  title: string;
  description?: string;
  failed?: boolean;
  children: ReactNode;
}) {
  return (
    <TraceCollapsible>
      <TraceCollapsibleTrigger>
        <TraceLine status={failed ? 'error' : undefined}>
          <TraceIcon>{icon}</TraceIcon>
          <TraceTitle>{title}</TraceTitle>
          {description ? <TraceDescription>{description}</TraceDescription> : null}
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2 text-xs">
        {children}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

function RunningStep({
  icon,
  running,
  title,
  description
}: {
  icon: ReactNode;
  running: boolean;
  title: string;
  description?: string;
}) {
  return (
    <TraceLine status={running ? 'running' : 'error'}>
      <TraceIcon>{icon}</TraceIcon>
      <TraceTitle>{title}</TraceTitle>
      {description ? <TraceDescription>{description}</TraceDescription> : null}
    </TraceLine>
  );
}

const ErrorText = ({ children }: { children: ReactNode }) => (
  <p className="break-words text-destructive">{children}</p>
);

function CandidateTable({ output }: { output: FindDictWordsOutput }) {
  const { caption, columns, rows } = parseDictTable(output.candidates_text);
  return (
    <>
      <p>{caption}</p>
      {rows.length > 0 ? (
        <div className="max-h-80 overflow-auto rounded-lg border border-border/70">
          <table className="w-full border-collapse">
            <thead className="sticky top-0 bg-muted/90 backdrop-blur">
              <tr>
                {columns.map((column) => (
                  <th
                    key={column}
                    className="border-b border-border/70 px-2 py-1.5 text-left font-semibold whitespace-nowrap text-foreground"
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="odd:bg-background even:bg-muted/30">
                  {row.map((cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      title={cell}
                      className="max-w-72 truncate border-b border-border/40 px-2 py-1 text-foreground"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}

/** find_dict_words: which akṣara was searched, and the candidates the agent read. */
export function FindDictWordsStep({
  part,
  streaming
}: {
  part: AgentToolPart<'find_dict_words'>;
  streaming: boolean;
}) {
  const icon = <BookMarkedIcon />;
  const akshara = part.input?.akshara;
  if (part.state === 'output-error') {
    return (
      <StepDetails icon={icon} title="Dictionary search failed" description={akshara} failed>
        <ErrorText>{part.errorText}</ErrorText>
      </StepDetails>
    );
  }
  if (part.state !== 'output-available') {
    return (
      <RunningStep
        icon={icon}
        running={streaming}
        title={streaming ? 'Finding words in the dictionaries' : 'Dictionary search interrupted'}
        description={akshara}
      />
    );
  }
  const { query, returned, total_candidates } = part.output;
  return (
    <StepDetails
      icon={icon}
      title={`Found words for ${query}`}
      description={`${returned} of ${total_candidates}`}
    >
      <CandidateTable output={part.output} />
    </StepDetails>
  );
}

/** What was asked: a word, an article, a declension, or several of them. */
const lookupLabel = (input: Partial<LookupDictWordInput> | undefined) =>
  [
    input?.query,
    input?.decline?.stem ? `declension of ${input.decline.stem}` : null,
    input?.entry_id ? `article #${input.entry_id}` : null
  ]
    .filter(Boolean)
    .join(' · ');

function LookupResult({ output }: { output: LookupDictWordOutput }) {
  const { search, entry, declension, errors } = output;
  return (
    <>
      {search && search.results.length === 0 ? <p>No article for “{search.query}”.</p> : null}
      {search?.forms.length ? (
        <p>
          Form of{' '}
          {[...new Set(search.forms.map(({ form, lemma }) => `${lemma} (${form})`))].join(', ')}
        </p>
      ) : null}
      {search && search.results.length > 0 ? (
        <dl className="flex max-h-80 flex-col gap-2 overflow-y-auto">
          {search.results.map((group) => (
            <div key={group.dict}>
              <dt className="font-semibold text-foreground">{group.dict_name}</dt>
              {group.entries.map((article) => (
                <dd key={article.id} className="break-words">
                  <span className="font-medium text-foreground">{article.headword}</span>{' '}
                  {article.text}
                </dd>
              ))}
            </div>
          ))}
        </dl>
      ) : null}
      {entry ? (
        <div className="max-h-80 overflow-y-auto">
          <p className="font-semibold text-foreground">
            {entry.headword} · {entry.dict_name}
          </p>
          <p className="break-words whitespace-pre-wrap">{entry.text}</p>
        </div>
      ) : null}
      {declension ? (
        <table className="w-fit border-collapse">
          <caption className="pb-1 text-left font-semibold text-foreground">
            {declension.stem}
          </caption>
          <tbody>
            {declension.rows.map((row) => (
              <tr key={row.vibhakti}>
                <th className="pr-3 text-left font-normal">{row.vibhakti}</th>
                {[row.eka, row.dvi, row.bahu].map((forms, index) => (
                  <td key={index} className="pr-3 text-foreground">
                    {forms.join(' / ') || '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {errors.map((error) => (
        <ErrorText key={error}>{error}</ErrorText>
      ))}
    </>
  );
}

function lookupSummary({ search, declension, entry }: LookupDictWordOutput) {
  const articles = search?.results.reduce((sum, group) => sum + group.entries.length, 0);
  return [
    articles === undefined ? null : `${articles} ${articles === 1 ? 'article' : 'articles'}`,
    entry ? 'full article' : null,
    declension ? 'declined' : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/** lookup_dict_word: articles, a full article or a declension. */
export function LookupDictWordStep({
  part,
  streaming
}: {
  part: AgentToolPart<'lookup_dict_word'>;
  streaming: boolean;
}) {
  const icon = <BookOpenTextIcon />;
  // while its input streams in, the nested stem may not be there yet
  const { query, entry_id, decline } = part.input ?? {};
  const label = lookupLabel({
    query,
    entry_id,
    decline: decline?.stem ? { stem: decline.stem, linga: decline.linga ?? 'pum' } : undefined
  });
  if (part.state === 'output-error') {
    return (
      <StepDetails icon={icon} title="Lookup failed" description={label} failed>
        <ErrorText>{part.errorText}</ErrorText>
      </StepDetails>
    );
  }
  if (part.state !== 'output-available') {
    return (
      <RunningStep
        icon={icon}
        running={streaming}
        title={streaming ? 'Looking up the dictionaries' : 'Lookup interrupted'}
        description={label}
      />
    );
  }
  return (
    <StepDetails
      icon={icon}
      title={label ? `Looked up ${label}` : 'Looked up the dictionaries'}
      description={lookupSummary(part.output)}
    >
      <LookupResult output={part.output} />
    </StepDetails>
  );
}

/**
 * propose_lesson_words before it is a card: being written, or refused by the checks. Quiet, since
 * the agent fixes a refused proposal and tries again by itself.
 */
export function ProposeWordsStep({
  part,
  streaming
}: {
  part: AgentToolPart<'propose_lesson_words'>;
  streaming: boolean;
}) {
  const icon = <BookTextIcon />;
  if (part.state === 'output-error') {
    return (
      <StepDetails icon={icon} title="Proposal failed" failed>
        <ErrorText>{part.errorText}</ErrorText>
      </StepDetails>
    );
  }
  if (part.state !== 'output-available') {
    const count = part.input?.words?.length ?? 0;
    return (
      <RunningStep
        icon={icon}
        running={streaming}
        title={streaming ? 'Proposing lesson words…' : 'Proposal interrupted'}
        description={count > 0 ? `${count} so far` : undefined}
      />
    );
  }
  const { errors } = part.output;
  return (
    <StepDetails
      icon={icon}
      title="Proposal needs fixes"
      description={`${errors.length} ${errors.length === 1 ? 'issue' : 'issues'}`}
    >
      <ul className="flex list-disc flex-col gap-0.5 pl-4">
        {errors.map((error) => (
          <li key={error}>{error}</li>
        ))}
      </ul>
    </StepDetails>
  );
}
