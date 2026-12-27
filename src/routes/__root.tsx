import { HeadContent, Scripts, createRootRouteWithContext } from '@tanstack/react-router';
import { TanStackRouterDevtoolsPanel } from '@tanstack/react-router-devtools';
import { ReactQueryDevtoolsPanel } from '@tanstack/react-query-devtools';
import { TanStackDevtools } from '@tanstack/react-devtools';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { createTRPCClient, httpBatchLink } from '@trpc/client';
import { useState } from 'react';

import robotoRegularUrl from '@fontsource/roboto/files/roboto-latin-400-normal.woff2?url';
import robotoMediumUrl from '@fontsource/roboto/files/roboto-latin-500-normal.woff2?url';
import robotoBoldUrl from '@fontsource/roboto/files/roboto-latin-700-normal.woff2?url';
import appCss from '../styles.css?url';
import '../app.scss';
import { TRPCProvider } from '~/api/client';
import transformer from '~/api/transformer';
import type { AppRouter } from '~/api/trpc_router';
import {
  createThemeInitScript,
  DEFAULT_THEME_STORAGE_KEY,
  ThemeProvider,
  type Theme
} from '~/components/theme-provider';
import Header from '@/components/Header';
import { Toaster } from '@/components/ui/sonner';
import { robotoSans } from '~/components/fonts';
import { cn } from '~/lib/utils';
import { RouteProgress } from '~/components/RouteProgress';
import PosthogInit from '~/components/tags/PosthogInit';
import NotFound from './-NotFound';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  ssr: true,
  head: () => ({
    meta: [
      {
        charSet: 'utf-8'
      },
      {
        name: 'viewport',
        content:
          'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'
      }
    ],
    links: [
      {
        rel: 'stylesheet',
        href: appCss
      },
      // The font of every page's text: fetched with the stylesheet instead of after it,
      // so text does not reflow when it swaps in.
      ...[robotoRegularUrl, robotoMediumUrl, robotoBoldUrl].map((href) => ({
        rel: 'preload',
        href,
        as: 'font',
        type: 'font/woff2',
        crossOrigin: 'anonymous' as const
      })),
      {
        rel: 'icon',
        href: '/favicon.ico'
      },
      {
        rel: 'apple-touch-icon',
        href: '/favicon.ico'
      }
    ]
  }),

  shellComponent: RootDocument,
  notFoundComponent: NotFound
});

const DEFAULT_THEME: Theme = 'system';
const THEME_STORAGE_KEY = DEFAULT_THEME_STORAGE_KEY;

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={cn('font-sans')}>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: createThemeInitScript(THEME_STORAGE_KEY, DEFAULT_THEME)
          }}
        />
        {/* ^ this fixes flickering on initial page load */}
        <HeadContent />
      </head>
      <body
        className={cn(
          robotoSans.className,
          'antialiased',
          'overflow-y-scroll sm:px-2 lg:px-3 xl:px-4 2xl:px-4'
        )}
      >
        <RouteProgress />
        <RootProviders>{children}</RootProviders>
        <PosthogInit />
        <Scripts />
      </body>
    </html>
  );
}

function RootProviders({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [trpcClient] = useState(() =>
    createTRPCClient<AppRouter>({
      links: [
        httpBatchLink({
          url: '/api/trpc',
          transformer
        })
      ]
    })
  );

  return (
    <ThemeProvider defaultTheme={DEFAULT_THEME} storageKey={THEME_STORAGE_KEY}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <div className="container mx-auto mb-12">
          <Toaster richColors={true} />
          <Header />
          {children}
        </div>
        {import.meta.env.DEV && (
          <TanStackDevtools
            config={{
              position: 'bottom-right'
            }}
            plugins={[
              {
                name: 'Tanstack Router',
                render: <TanStackRouterDevtoolsPanel />
              },
              {
                name: 'Tanstack Query',
                render: <ReactQueryDevtoolsPanel />
              }
            ]}
          />
        )}
      </TRPCProvider>
    </ThemeProvider>
  );
}
