import { dbClient_ext, dbDataFileName, queryClient } from './client';
import { readFile } from 'fs/promises';
import { dbMode, take_input } from '~/tools/kry.server';
import {
  audio_assets,
  gesture_text_key_lesson_category_join,
  image_assets,
  lesson_categories,
  lesson_gestures,
  text_gesture_variants,
  text_gesture_revisions,
  text_gestures,
  text_lesson_words,
  text_lessons,
  user_gesture_recordings,
  user_gesture_recording_vectors,
  agent_chats,
  agent_messages
} from '~/db/schema';
import {
  AudioAssetsSchemaZod,
  ImageAssetsSchemaZod,
  LessonGesturesSchemaZod,
  TextGesturesSchemaZod,
  TextGestureVariantsSchemaZod,
  TextGestureRevisionsSchemaZod,
  TextLessonsSchemaZod,
  TextLessonWordsSchemaZod,
  GestureTextKeyLessonCategoryJoinSchemaZod,
  LessonCategoriesSchemaZod,
  UserGestureRecordingsSchemaZod,
  UserGestureRecordingVectorsSchemaZod,
  AgentChatsSchemaZod,
  AgentMessagesSchemaZod
} from '~/db/schema_zod';
import { z } from 'zod';
import { type InferInsertModel, sql } from 'drizzle-orm';
import chalk from 'chalk';

/** A backup written before gestures had font variants: strokes and glyph on `text_gestures`. */
const PreVariantsBackupSchema = z.looseObject({
  text_gestures: z.array(
    z.looseObject({
      id: z.number(),
      gestures: z.array(z.looseObject({ points: z.array(z.unknown()) }))
    })
  ),
  text_gesture_variants: z.undefined().optional()
});

/**
 * Gives an older backup its variants: each gesture's strokes and glyph become its one variant,
 * current when it has strokes (as `migrate_gesture_variants.ts` does).
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- parsed JSON, validated by the caller
const withVariants = (backup: unknown) => {
  const old = PreVariantsBackupSchema.safeParse(backup);
  if (!old.success) return backup;
  return {
    ...old.data,
    text_gesture_variants: old.data.text_gestures.map((gesture) => ({
      ...gesture,
      text_gesture_id: gesture.id,
      is_current: gesture.gestures.some((stroke) => stroke.points.length > 0)
    }))
  };
};

const main = async () => {
  /*
   Better backup & restore tools like `pg_dump` and `pg_restore` should be used.
  
   Although Here the foriegn key relations are not that complex so we are doing it manually
  */
  if (!(await confirm_environemnt())) return;

  console.log(`Insering Data into ${dbMode} Database...`);

  const in_file_name = dbDataFileName;

  const data = z
    .object({
      text_gestures: TextGesturesSchemaZod.array(),
      text_gesture_variants: TextGestureVariantsSchemaZod.array(),
      // Optional so backups written before gestures used lesson categories still restore.
      gesture_text_key_lesson_category_join: GestureTextKeyLessonCategoryJoinSchemaZod.array()
        .optional()
        .default([]),
      lesson_categories: LessonCategoriesSchemaZod.array(),
      // revision: missing in backups written before lessons had one
      text_lessons: TextLessonsSchemaZod.extend({ revision: z.int().default(1) }).array(),
      lesson_gestures: LessonGesturesSchemaZod.array(),
      text_lesson_words: TextLessonWordsSchemaZod.array(),
      audio_assets: AudioAssetsSchemaZod.array(),
      image_assets: ImageAssetsSchemaZod.array(),
      user_gesture_recordings: UserGestureRecordingsSchemaZod.array(),
      user_gesture_recording_vectors: UserGestureRecordingVectorsSchemaZod.array(),
      // Optional so backups written before agent chats existed still restore.
      agent_chats: AgentChatsSchemaZod.extend({
        // missing in backups written before focused chats had a font
        focus_font_family: z.string().nullish(),
        // missing in backups written before chats could focus on a lesson
        focus_lesson_id: z.int().nullish()
      })
        .array()
        .optional()
        .default([]),
      agent_messages: AgentMessagesSchemaZod.array().optional().default([]),
      // Optional so backups written before revisions were kept still restore (without history).
      text_gesture_revisions: TextGestureRevisionsSchemaZod.array().optional().default([])
    })
    .parse(withVariants(JSON.parse((await readFile(`./out/${in_file_name}`)).toString())));

  dbClient_ext.transaction(async (tx) => {
    // deleting all the tables initially
    try {
      await tx.delete(agent_messages);
      await tx.delete(text_gesture_variants);
      await tx.delete(text_gestures);
      await tx.delete(text_lessons);
      await tx.delete(gesture_text_key_lesson_category_join);
      await tx.delete(lesson_categories);
      await tx.delete(lesson_gestures);
      await tx.delete(text_lesson_words);
      await tx.delete(audio_assets);
      await tx.delete(image_assets);
      await tx.delete(user_gesture_recordings);
      await tx.delete(user_gesture_recording_vectors);
      await tx.delete(agent_chats);
      console.log(chalk.green('✓ Deleted All Tables Successfully'));
    } catch (e) {
      console.log(chalk.red('✗ Error while deleting tables:'), chalk.yellow(e));
    }

    // inserting audio assets
    try {
      await tx.insert(audio_assets).values(data.audio_assets);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`audio_assets`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting audio assets:'), chalk.yellow(e));
    }

    // inserting image assets
    try {
      await tx.insert(image_assets).values(data.image_assets);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`image_assets`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting image assets:'), chalk.yellow(e));
    }

    // inserting text gestures
    try {
      await tx
        .insert(text_gestures)
        .values(
          /* SAFETY: validated at boundary - type assertion is safe based on prior schema check */ data.text_gestures as InferInsertModel<
            typeof text_gestures
          >[]
        );
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`text_gestures`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting text gestures:'), chalk.yellow(e));
    }

    // inserting text gesture variants (after text gestures: FK text_gesture_id)
    try {
      for (let i = 0; i < data.text_gesture_variants.length; i += 1000) {
        await tx
          .insert(text_gesture_variants)
          .values(
            /* SAFETY: validated at boundary - type assertion is safe based on prior schema check */ data.text_gesture_variants.slice(
              i,
              i + 1000
            ) as InferInsertModel<typeof text_gesture_variants>[]
          );
      }
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`text_gesture_variants`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting text gesture variants:'), chalk.yellow(e));
    }

    // inserting lesson categories
    try {
      await tx.insert(lesson_categories).values(data.lesson_categories);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`lesson_categories`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting lesson categories:'), chalk.yellow(e));
    }

    // inserting gesture text key ↔ lesson category join (after lesson categories, for the FK)
    try {
      if (data.gesture_text_key_lesson_category_join.length > 0) {
        await tx
          .insert(gesture_text_key_lesson_category_join)
          .values(data.gesture_text_key_lesson_category_join);
      }
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`gesture_text_key_lesson_category_join`')
      );
    } catch (e) {
      console.log(
        chalk.red('✗ Error while inserting gesture text key lesson category join:'),
        chalk.yellow(e)
      );
    }

    // inserting text lessons
    try {
      await tx.insert(text_lessons).values(data.text_lessons);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`text_lessons`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting text lessons:'), chalk.yellow(e));
    }

    // inserting lesson gestures
    try {
      await tx.insert(lesson_gestures).values(data.lesson_gestures);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`lesson_gestures`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting lesson gestures:'), chalk.yellow(e));
    }

    // inserting text lesson words
    try {
      await tx.insert(text_lesson_words).values(data.text_lesson_words);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`text_lesson_words`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting text lesson words:'), chalk.yellow(e));
    }

    // inserting user gesture recordings
    try {
      await tx.insert(user_gesture_recordings).values(data.user_gesture_recordings);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`user_gesture_recordings`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting user gesture recordings:'), chalk.yellow(e));
    }

    // inserting user gesture recording vectors
    try {
      await tx.insert(user_gesture_recording_vectors).values(data.user_gesture_recording_vectors);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`user_gesture_recording_vectors`')
      );
    } catch (e) {
      console.log(
        chalk.red('✗ Error while inserting user gesture recording vectors:'),
        chalk.yellow(e)
      );
    }

    // inserting agent chats (before agent_messages: FK chat_id)
    try {
      await tx
        .insert(agent_chats)
        .values(
          /* SAFETY: validated at boundary - type assertion is safe based on prior schema check */ data.agent_chats as InferInsertModel<
            typeof agent_chats
          >[]
        );
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`agent_chats`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting agent chats:'), chalk.yellow(e));
    }

    // inserting agent messages
    try {
      await tx.insert(agent_messages).values(data.agent_messages);
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`agent_messages`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting agent messages:'), chalk.yellow(e));
    }

    // inserting text gesture revisions (after variants and agent chats: FKs variant and chat_id);
    // practice attempts name the revision they were scored against
    try {
      for (let i = 0; i < data.text_gesture_revisions.length; i += 1000) {
        await tx
          .insert(text_gesture_revisions)
          .values(
            /* SAFETY: validated at boundary - type assertion is safe based on prior schema check */ data.text_gesture_revisions.slice(
              i,
              i + 1000
            ) as InferInsertModel<typeof text_gesture_revisions>[]
          );
      }
      console.log(
        chalk.green('✓ Successfully added values into table'),
        chalk.blue('`text_gesture_revisions`')
      );
    } catch (e) {
      console.log(chalk.red('✗ Error while inserting text gesture revisions:'), chalk.yellow(e));
    }

    // resetting SERIAL
    try {
      await tx.execute(
        sql`SELECT setval('"text_gestures_id_seq"', (select MAX(id) from "text_gestures"))`
      );
      await tx.execute(
        sql`SELECT setval('"text_gesture_variants_id_seq"', (select MAX(id) from "text_gesture_variants"))`
      );
      await tx.execute(
        sql`SELECT setval('"text_gesture_revisions_id_seq"', (select MAX(id) from "text_gesture_revisions"))`
      );
      await tx.execute(
        sql`SELECT setval('"lesson_categories_id_seq"', (select MAX(id) from "lesson_categories"))`
      );
      await tx.execute(
        sql`SELECT setval('"gesture_text_key_lesson_category_join_id_seq"', (select MAX(id) from "gesture_text_key_lesson_category_join"))`
      );
      await tx.execute(
        sql`SELECT setval('"text_lessons_id_seq"', (select MAX(id) from "text_lessons"))`
      );
      await tx.execute(
        sql`SELECT setval('"text_lesson_words_id_seq"', (select MAX(id) from "text_lesson_words"))`
      );
      await tx.execute(
        sql`SELECT setval('"audio_assets_id_seq"', (select MAX(id) from "audio_assets"))`
      );
      await tx.execute(
        sql`SELECT setval('"image_assets_id_seq"', (select MAX(id) from "image_assets"))`
      );
      await tx.execute(
        sql`SELECT setval('"user_gesture_recordings_id_seq"', (select MAX(id) from "user_gesture_recordings"))`
      );
      await tx.execute(
        sql`SELECT setval('"user_gesture_recording_vectors_id_seq"', (select MAX(id) from "user_gesture_recording_vectors"))`
      );
      console.log(chalk.green('✓ Successfully resetted ALL SERIAL'));
    } catch (e) {
      console.log(chalk.red('✗ Error while resetting SERIAL:'), chalk.yellow(e));
    }
  });
};
main().then(() => {
  queryClient.end();
});

async function confirm_environemnt() {
  let confirmation: string = await take_input(`Are you sure INSERT in ${dbMode} ? `);
  if (['yes', 'y'].includes(confirmation)) return true;
  return false;
}
