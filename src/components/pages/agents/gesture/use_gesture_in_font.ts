import { useQuery } from '@tanstack/react-query';
import { useTRPC } from '~/api/client';
import { parseFontFamily } from '~/state/font_scripts';

/**
 * A gesture in one of its fonts: its saved strokes and glyph there, or (`variant_exists: false`)
 * where a new variant would start. Without a font, in the one it is shown in.
 */
export function useGestureInFont(
  gestureId: number | null,
  font: string | null | undefined,
  options: { enabled?: boolean; staleTime?: number } = {}
) {
  const trpc = useTRPC();
  return useQuery(
    trpc.agents.get_gesture.queryOptions(
      { id: gestureId ?? 0, font_family: font ? parseFontFamily(font) : undefined },
      {
        ...options,
        enabled: gestureId !== null && (options.enabled ?? true),
        // switching fonts keeps the gesture on screen until the other font is loaded
        placeholderData: (prev) => (prev?.id === gestureId ? prev : undefined)
      }
    )
  );
}
