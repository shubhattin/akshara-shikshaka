import { dbClient_ext as db, dbDataFileName, queryClient } from './client';
import { writeFile } from 'fs/promises';
import { dbMode, make_dir, take_input } from '~/tools/kry.server';

export const import_data = async (confirm_env = true) => {
  if (confirm_env && !(await confirm_environemnt())) return;

  console.log(`Fetching Data from ${dbMode} Database...`);

  const text_gestures = await db.query.text_gestures.findMany();
  const text_gesture_variants = await db.query.text_gesture_variants.findMany();
  // read by the scoring scripts: the versions attempts were practised against (not restored)
  const text_gesture_revisions = await db.query.text_gesture_revisions.findMany();
  const gesture_text_key_lesson_category_join =
    await db.query.gesture_text_key_lesson_category_join.findMany();
  const text_lessons = await db.query.text_lessons.findMany();
  const lesson_categories = await db.query.lesson_categories.findMany();
  const lesson_gestures = await db.query.lesson_gestures.findMany();
  const text_lesson_words = await db.query.text_lesson_words.findMany();
  const audio_assets = await db.query.audio_assets.findMany();
  const image_assets = await db.query.image_assets.findMany();
  const user_gesture_recordings = await db.query.user_gesture_recordings.findMany();
  const user_gesture_recording_vectors = await db.query.user_gesture_recording_vectors.findMany();
  const agent_chats = await db.query.agent_chats.findMany();
  const agent_messages = await db.query.agent_messages.findMany();

  const json_data = {
    text_gestures,
    text_gesture_variants,
    text_gesture_revisions,
    gesture_text_key_lesson_category_join,
    text_lessons,
    lesson_categories,
    lesson_gestures,
    text_lesson_words,
    audio_assets,
    image_assets,
    user_gesture_recordings,
    user_gesture_recording_vectors,
    agent_chats,
    agent_messages
  };

  await make_dir('./out');
  await writeFile(`./out/${dbDataFileName}`, JSON.stringify(json_data, null, 2));
};

if (require.main === module) {
  import_data().then(() => {
    queryClient.end();
  });
}

async function confirm_environemnt() {
  let confirmation: string = await take_input(`Are you sure SELECT from ${dbMode} ? `);
  if (['yes', 'y'].includes(confirmation)) return true;
  return false;
}
