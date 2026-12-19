import { script_list_obj, SCRIPT_LIST_IDS, lang_list_obj, LANG_LIST_IDS } from './lang_list';

export const get_script_id_from_cookie = (value?: string) => {
  if (value && SCRIPT_LIST_IDS.includes(parseInt(value))) {
    return parseInt(value);
  } else {
    return script_list_obj['Devanagari']!;
  }
};

export const get_lesson_lang_id_from_cookie = (value?: string) => {
  if (value && LANG_LIST_IDS.includes(parseInt(value))) {
    return parseInt(value);
  } else {
    return lang_list_obj['Sanskrit']!;
  }
};

export const SCRIPT_ID_COOKIE_KEY = 'script_id';
export const LESSON_LANG_ID_COOKIE_KEY = 'lesson_lang_id';
