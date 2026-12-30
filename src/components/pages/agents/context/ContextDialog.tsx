import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { PlugIcon } from 'lucide-react';
import { useTRPC } from '~/api/client';
import type { AgentKind } from '~/agents/agent_kinds';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger
} from '~/components/ui/accordion';
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle
} from '~/components/ui/code-block';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '~/components/ui/dialog';
import { Skeleton } from '~/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '~/components/ui/tabs';
import type { FontFamily } from '~/state/font_families';
import { AgentMarkdown } from '../chat/AgentMarkdown';

const approxTokens = (text: string) => Math.round(text.length / 3.5);

const STYLE_GUIDES_TAB = 'style_guides';
const MCP_SERVERS_TAB = 'mcp_servers';
/** Open on first view; the others stay folded until clicked. */
const OPEN_GUIDE = 'Devanagari';

type StyleGuide = { scripts: string[]; markdown: string };

type McpServerSummary = {
  name: string;
  version: string | null;
  endpoint: string;
  configured: boolean;
  connected: boolean;
  error: string | null;
  instructions: string | null;
  total_tools: number;
  in_use_count: number;
  agent_wrappers: string[];
  tools: { name: string; description: string; in_use: boolean; exposed_as: string | null }[];
};

function McpServersPanel({ servers }: { servers: McpServerSummary[] }) {
  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto rounded-lg border border-border/70 p-4">
      {servers.map((server) => {
        const activeTools = server.tools.filter((tool) => tool.in_use);
        const unusedTools = server.tools.filter((tool) => !tool.in_use);
        const statusLabel = !server.configured
          ? 'Not configured'
          : server.connected
            ? 'Connected'
            : 'Unreachable';
        const statusStyle = !server.configured
          ? 'border-border bg-secondary text-secondary-foreground'
          : server.connected
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
            : 'border-destructive/40 bg-destructive/10 text-destructive';

        return (
          <div key={server.endpoint} className="flex flex-col gap-4">
            <div className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 p-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <PlugIcon className="size-4 text-muted-foreground" />
                  <span className="font-semibold">{server.name}</span>
                  {server.version ? (
                    <span className="font-mono text-xs text-muted-foreground">
                      v{server.version}
                    </span>
                  ) : null}
                  <span
                    className={`rounded-md border px-1.5 py-px text-[11px] leading-4 font-medium ${statusStyle}`}
                  >
                    {statusLabel}
                  </span>
                </div>
                <p className="font-mono text-xs break-all text-muted-foreground">
                  {server.endpoint}
                </p>
              </div>
              <div className="text-right text-xs text-muted-foreground">
                <div className="font-medium text-foreground">
                  {server.total_tools > 0
                    ? `${server.in_use_count} of ${server.total_tools} MCP tools in use`
                    : `${server.in_use_count} MCP tools wired`}
                </div>
                <div>
                  Exposed via{' '}
                  {server.agent_wrappers.map((wrapper, index) => (
                    <span key={wrapper}>
                      {index > 0 ? ', ' : ''}
                      <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                        {wrapper}
                      </code>
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {server.error ? (
              <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
                {server.error}
              </p>
            ) : null}

            <div className="space-y-2">
              <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Tools in use ({activeTools.length || server.in_use_count})
              </h4>
              <p className="text-xs text-muted-foreground">
                Only these tools are called from Akshara and compacted server-side so the remaining
                MCP tool schemas don't bloat every turn.
              </p>
              {activeTools.length > 0 ? (
                <ul className="divide-y rounded-lg border border-border/70">
                  {activeTools.map((tool) => (
                    <li key={tool.name} className="space-y-1 p-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="font-mono text-xs font-semibold">{tool.name}</code>
                        {tool.exposed_as ? (
                          <span className="rounded border border-border px-1.5 py-px font-mono text-[10px] text-muted-foreground">
                            via {tool.exposed_as}
                          </span>
                        ) : null}
                      </div>
                      {tool.description ? (
                        <p className="text-xs text-muted-foreground">{tool.description}</p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            {server.instructions ? (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                  MCP server prompt / instructions
                </h4>
                <CodeBlock size="sm">
                  <CodeBlockHeader>
                    <CodeBlockTitle>
                      Server instructions · ~{approxTokens(server.instructions).toLocaleString()}{' '}
                      tokens (metadata only, not injected verbatim)
                    </CodeBlockTitle>
                    <CodeBlockActions>
                      <CodeBlockCopyButton value={server.instructions} />
                    </CodeBlockActions>
                  </CodeBlockHeader>
                  <CodeBlockContent wrap>{server.instructions}</CodeBlockContent>
                </CodeBlock>
              </div>
            ) : null}

            {unusedTools.length > 0 ? (
              <Accordion multiple className="rounded-lg border border-border/70 px-3">
                <AccordionItem value="unused-tools" className="border-none">
                  <AccordionTrigger className="py-2.5 text-xs font-semibold text-muted-foreground">
                    Other tools on this MCP server ({unusedTools.length} not mounted)
                  </AccordionTrigger>
                  <AccordionContent className="pb-3">
                    <ul className="divide-y">
                      {unusedTools.map((tool) => (
                        <li key={tool.name} className="space-y-0.5 py-2 first:pt-0 last:pb-0">
                          <code className="font-mono text-xs font-medium">{tool.name}</code>
                          {tool.description ? (
                            <p className="text-xs text-muted-foreground">{tool.description}</p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </AccordionContent>
                </AccordionItem>
              </Accordion>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/** The script style guides: one folded section each, rendered as Markdown. */
function StyleGuides({ guides }: { guides: StyleGuide[] }) {
  return (
    <div className="h-full overflow-y-auto rounded-lg border border-border/70 px-4 py-3">
      <p className="text-sm text-muted-foreground">
        Not part of the system prompt. Each script's guide is sent once per chat, with the first @
        mention of a gesture in that script.
      </p>
      <Accordion multiple defaultValue={[OPEN_GUIDE]} className="mt-2">
        {guides.map((guide) => (
          <AccordionItem key={guide.scripts[0]} value={guide.scripts[0]}>
            <AccordionTrigger className="items-center gap-3 font-semibold">
              <span className="flex-1">{guide.scripts.join(' / ')}</span>
              <span className="text-xs font-normal text-muted-foreground">
                ~{approxTokens(guide.markdown).toLocaleString()} tokens
              </span>
            </AccordionTrigger>
            <AccordionContent className="pb-4">
              <AgentMarkdown>{guide.markdown}</AgentMarkdown>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  );
}

function mcpDotClass(server: McpServerSummary | undefined): string {
  if (!server?.configured) return 'bg-muted-foreground/60';
  return server.connected ? 'bg-emerald-500' : 'bg-destructive';
}

function mcpTabLabel(server: McpServerSummary | undefined): string {
  return server && server.total_tools > 0
    ? `MCP (${server.in_use_count}/${server.total_tools})`
    : 'MCP';
}

function McpTabTrigger({ server, index }: { server: McpServerSummary; index: number }) {
  return (
    <TabsTrigger value={MCP_SERVERS_TAB} className="gap-1.5">
      <span className={`size-1.5 rounded-full ${mcpDotClass(server)}`} aria-hidden="true" />
      {index}. {mcpTabLabel(server)}
    </TabsTrigger>
  );
}

function resolveActiveTab(
  tab: string | null,
  sections: readonly { id: string }[],
  hasGuides: boolean,
  hasMcp: boolean
): string {
  const fallback = sections[0]?.id ?? 'system_prompt';
  if (!tab) return fallback;
  if (tab === STYLE_GUIDES_TAB && hasGuides) return tab;
  if (tab === MCP_SERVERS_TAB && hasMcp) return tab;
  return sections.some((section) => section.id === tab) ? tab : fallback;
}

/** Everything the agent reads before the conversation, one tab per section. */
export function ContextDialog({
  open,
  onOpenChange,
  agentKind,
  focusGestureId,
  focusFontFamily,
  focusLessonId
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentKind: AgentKind;
  /** A focused chat's gesture: its section (notes, sibling scripts) is shown too */
  focusGestureId?: number | null;
  /** The font that chat draws */
  focusFontFamily?: FontFamily | null;
  /** A focused Word Creator chat's lesson: its words and dictionary candidates are shown too */
  focusLessonId?: number | null;
}) {
  const trpc = useTRPC();
  const context_q = useQuery(
    trpc.agents.get_context.queryOptions(
      {
        agent_kind: agentKind,
        focus_gesture_id: focusGestureId ?? undefined,
        focus_font_family: focusFontFamily ?? undefined,
        focus_lesson_id: focusLessonId ?? undefined
      },
      { enabled: open }
    )
  );
  const sections = context_q.data?.sections ?? [];
  const guides = context_q.data?.style_guides ?? [];
  const mcpServers = context_q.data?.mcp_servers ?? [];
  const [tab, setTab] = useState<string | null>(null);
  const primaryMcp = mcpServers[0];
  const activeTab = resolveActiveTab(tab, sections, guides.length > 0, primaryMcp !== undefined);
  const mcpTabIndex = sections.length + (guides.length > 0 ? 1 : 0) + 1;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(88dvh,56rem)] flex-col gap-0 p-0 sm:max-w-4xl">
        <DialogHeader className="gap-1 border-b border-border/70 p-4 pr-12">
          <DialogTitle>Agent context</DialogTitle>
          <DialogDescription>
            What the agent reads before your messages, in this order.
          </DialogDescription>
        </DialogHeader>

        {context_q.isPending ? (
          <div className="flex flex-col gap-2 p-4">
            <Skeleton className="h-8 w-80" />
            <Skeleton className="h-96 w-full" />
          </div>
        ) : (
          <Tabs
            value={activeTab}
            onValueChange={(value) => setTab(String(value))}
            className="flex min-h-0 flex-1 flex-col gap-3 p-4"
          >
            <TabsList className="max-w-full overflow-x-auto">
              {sections.map((section, index) => (
                <TabsTrigger key={section.id} value={section.id}>
                  {index + 1}. {section.title}
                </TabsTrigger>
              ))}
              {guides.length > 0 && (
                <TabsTrigger value={STYLE_GUIDES_TAB}>
                  {sections.length + 1}. Style guides
                </TabsTrigger>
              )}
              {primaryMcp ? <McpTabTrigger server={primaryMcp} index={mcpTabIndex} /> : null}
            </TabsList>
            {sections.map((section) => (
              <TabsContent key={section.id} value={section.id} className="min-h-0 flex-1">
                <CodeBlock size="sm" className="h-full">
                  <CodeBlockHeader>
                    <CodeBlockTitle>
                      {section.title} · ~{approxTokens(section.content).toLocaleString()} tokens
                    </CodeBlockTitle>
                    <CodeBlockActions>
                      <CodeBlockCopyButton value={section.content} />
                    </CodeBlockActions>
                  </CodeBlockHeader>
                  <CodeBlockContent wrap className="min-h-0 flex-1">
                    {section.content}
                  </CodeBlockContent>
                </CodeBlock>
              </TabsContent>
            ))}
            {guides.length > 0 && (
              <TabsContent value={STYLE_GUIDES_TAB} className="min-h-0 flex-1">
                <StyleGuides guides={guides} />
              </TabsContent>
            )}
            {mcpServers.length > 0 && (
              <TabsContent value={MCP_SERVERS_TAB} className="min-h-0 flex-1">
                <McpServersPanel servers={mcpServers} />
              </TabsContent>
            )}
          </Tabs>
        )}
      </DialogContent>
    </Dialog>
  );
}
