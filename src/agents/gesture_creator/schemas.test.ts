import { asSchema, validateUIMessages, type JSONSchema7 } from 'ai';
import { describe, expect, it } from 'vitest';
import { AGENT_DATA_SCHEMAS } from '~/agents/gesture_refs';
import { createGestureCreatorTools } from '~/agents/tools/gesture_creator_tools';
import type { AgentUIMessage } from '~/agents/ui_message';
import {
  inspect_glyph_input_schema,
  propose_gesture_input_schema,
  proposed_gesture_schema,
  suggest_gesture_note_input_schema,
  trace_strokes_input_schema
} from './schemas';

type SchemaNode = JSONSchema7 | boolean;

/** Find any JSON Schema tuple node (`items: [...]` or `prefixItems`), which Gemini's Schema protobuf rejects. */
function findTupleSchemaPaths(node: SchemaNode, path = '$'): string[] {
  if (node === true || node === false) return [];
  const found: string[] = [];
  if ('prefixItems' in node) found.push(`${path}.prefixItems`);
  if (Array.isArray(node.items)) {
    found.push(`${path}.items`);
    for (const [index, child] of node.items.entries()) {
      found.push(...findTupleSchemaPaths(child, `${path}.items[${index}]`));
    }
  } else if (node.items) {
    found.push(...findTupleSchemaPaths(node.items, `${path}.items`));
  }
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    found.push(...findTupleSchemaPaths(child, `${path}.properties.${key}`));
  }
  for (const group of ['anyOf', 'oneOf', 'allOf'] as const) {
    const entries = node[group];
    if (!entries) continue;
    for (const [index, child] of entries.entries()) {
      found.push(...findTupleSchemaPaths(child, `${path}.${group}[${index}]`));
    }
  }
  return found;
}

describe('gesture creator tool schemas', () => {
  it('emit no JSON Schema tuple arrays (Gemini rejects repeating `items`)', async () => {
    const schemas = [
      ['inspect_glyph', await asSchema(inspect_glyph_input_schema).jsonSchema],
      ['trace_strokes', await asSchema(trace_strokes_input_schema).jsonSchema],
      ['propose_gesture', await asSchema(propose_gesture_input_schema).jsonSchema],
      ['suggest_gesture_note', await asSchema(suggest_gesture_note_input_schema).jsonSchema]
    ] as const;

    for (const [name, jsonSchema] of schemas) {
      expect(findTupleSchemaPaths(jsonSchema, name)).toEqual([]);
    }
  });

  it('still requires 2-number coordinates for waypoints and dots', () => {
    expect(
      trace_strokes_input_schema.safeParse({
        gesture_id: 1,
        strokes: [
          {
            waypoints: [
              [10, 20],
              [30, 40]
            ]
          },
          { dot: [50, 60] }
        ]
      }).success
    ).toBe(true);

    expect(
      trace_strokes_input_schema.safeParse({
        gesture_id: 1,
        strokes: [{ dot: [50] }]
      }).success
    ).toBe(false);

    expect(
      trace_strokes_input_schema.safeParse({
        gesture_id: 1,
        strokes: [{ dot: [50, 60, 70] }]
      }).success
    ).toBe(false);
  });

  it('keeps previously stored chat and batch messages valid', async () => {
    const tools = createGestureCreatorTools(() => []);
    const stored: AgentUIMessage[] = [
      {
        id: 'u1',
        role: 'user',
        parts: [
          {
            type: 'data-draft_edit',
            data: {
              edit_id: 'edit-1',
              gesture_id: 42,
              base_id: 'call-1',
              strokes: [
                {
                  waypoints: [
                    [100, 120],
                    [150, 180]
                  ],
                  label: 'Loop'
                },
                { dot: [200, 90], label: 'Bindu' }
              ],
              origins: [
                { from: [1], reversed: false },
                { from: [2], reversed: false }
              ],
              deleted: [],
              marks: [],
              preview: [
                [
                  [100, 120],
                  [150, 180]
                ]
              ]
            }
          },
          { type: 'text', text: 'Updated strokes' }
        ]
      },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-trace_strokes',
            toolCallId: 'call-1',
            state: 'output-available',
            input: {
              gesture_id: 42,
              strokes: [
                {
                  waypoints: [
                    [100, 120],
                    [150, 180]
                  ],
                  label: 'Loop'
                },
                { dot: [200, 90], label: 'Bindu' }
              ]
            },
            output: {
              gesture_id: 42,
              glyph: {
                font_family: 'Noto Sans Devanagari',
                font_size: 200,
                text_center_offset: [0, 0]
              },
              ok: true,
              strokes: [],
              coverage: 1,
              uncovered: [],
              retraced: 0,
              missed_dots: [],
              issues: [],
              images: {}
            }
          }
        ]
      }
    ];

    const validated = await validateUIMessages<AgentUIMessage>({
      messages: stored,
      tools,
      dataSchemas: AGENT_DATA_SCHEMAS
    });
    expect(validated).toHaveLength(2);
    expect(
      proposed_gesture_schema.safeParse({
        gesture_id: 42,
        uuid: '123e4567-e89b-12d3-a456-426614174000',
        text: 'क',
        script_id: 1,
        font_family: 'Noto Sans Devanagari',
        font_size: 200,
        text_center_offset: [0, -10],
        gestures: [
          {
            index: 0,
            width: 12,
            color: 'red',
            duration: 600,
            anim_fn: 'linear',
            simulate_pressure: false,
            points: [
              [100, 120],
              [150, 180]
            ]
          }
        ],
        summary: 'Loop, Bindu'
      }).success
    ).toBe(true);
  });
});
