/**
 * Canonical Show-Control Catalog for TV «Что? Где? Когда?»
 * Isomorphic ES module shared by Node.js server/tests and Browser UI/Engines.
 */

export const CATEGORIES = Object.freeze([
  Object.freeze({
    id: "opening",
    title: "Открытие игры",
    accent: "gold",
    priority: "secondary",
  }),
  Object.freeze({
    id: "gameplay",
    title: "Ход раунда",
    accent: "amber",
    priority: "primary",
  }),
  Object.freeze({
    id: "answers",
    title: "Ответ и счёт (межраундовые)",
    accent: "emerald-crimson",
    priority: "primary",
  }),
  Object.freeze({
    id: "specials",
    title: "Секторы и паузы",
    accent: "cyan",
    priority: "secondary",
  }),
  Object.freeze({
    id: "finale",
    title: "Финал игры",
    accent: "purple",
    priority: "secondary",
  }),
]);

export const IDLE_CEILING_VIDEO = Object.freeze({
  id: "idle",
  title: "Фоновая атмосфера зала (постоянный цикл)",
  loop: true,
  visualPreset: "casino_ambient",
});

const EMPTY_BEEPS = Object.freeze([]);

const MINUTE_60_BEEPS = Object.freeze([
  Object.freeze({ atSec: 0, type: "start" }),
  Object.freeze({ atSec: 50, type: "warn" }),
  Object.freeze({ atSec: 60, type: "end" }),
]);

const BLITZ_20_BEEPS = Object.freeze([
  Object.freeze({ atSec: 0, type: "start" }),
  Object.freeze({ atSec: 15, type: "warn" }),
  Object.freeze({ atSec: 20, type: "end" }),
]);

function defineCue({
  id,
  category,
  title,
  subtitle,
  hotkey,
  hotkeyLabel,
  variant,
  durationSec,
  beeps = EMPTY_BEEPS,
  visualPreset,
  holdVideoOnEnd = false,
  visualOnly = false,
}) {
  return Object.freeze({
    id,
    category,
    title,
    subtitle,
    hotkey,
    hotkeyLabel,
    variant,
    durationSec,
    beeps,
    synthPreset: id,
    visualPreset,
    holdVideoOnEnd: Boolean(holdVideoOnEnd),
    visualOnly: Boolean(visualOnly),
  });
}

export const CUES = Object.freeze([
  // Opening
  defineCue({
    id: "intro_queen",
    category: "opening",
    title: "«Что наша жизнь? Игра!»",
    subtitle: "Ария Германа · Заставка (2013)",
    hotkey: "KeyQ",
    hotkeyLabel: "Q",
    variant: "gold",
    durationSec: 18,
    visualPreset: "opening",
  }),
  defineCue({
    id: "zarathustra",
    category: "opening",
    title: "«Так говорил Заратустра»",
    subtitle: "Выход знатоков за стол",
    hotkey: "KeyZ",
    hotkeyLabel: "Z",
    variant: "gold",
    durationSec: 22,
    visualPreset: "opening",
  }),
  defineCue({
    id: "team_present",
    category: "opening",
    title: "Представление команды",
    subtitle: "Hooked on Swing / In the Mood",
    hotkey: "KeyT",
    hotkeyLabel: "T",
    variant: "default",
    durationSec: 16,
    visualPreset: "opening",
  }),

  // Gameplay (Primary)
  defineCue({
    id: "volchok",
    category: "gameplay",
    title: "Волчок",
    subtitle: "«Дикая лошадь»",
    hotkey: "KeyV",
    hotkeyLabel: "V",
    variant: "gold",
    durationSec: 14,
    visualPreset: "volchok",
  }),
  defineCue({
    id: "gong",
    category: "gameplay",
    title: "Гонг",
    subtitle: "Сигнал к вопросу",
    hotkey: "KeyG",
    hotkeyLabel: "G",
    variant: "gold",
    durationSec: 6,
    visualPreset: "gong",
  }),
  defineCue({
    id: "minute_60",
    category: "gameplay",
    title: "Минута обсуждения — 60 сек",
    subtitle: "Бип 50с + Финал 60с",
    hotkey: "KeyM",
    hotkeyLabel: "M",
    variant: "timer",
    durationSec: 60,
    beeps: MINUTE_60_BEEPS,
    visualPreset: "timer_60",
  }),
  defineCue({
    id: "blitz_20",
    category: "gameplay",
    title: "Блиц / Суперблиц — 20 сек",
    subtitle: "Бип 15с + Финал 20с",
    hotkey: "KeyB",
    hotkeyLabel: "B",
    variant: "timer",
    durationSec: 20,
    beeps: BLITZ_20_BEEPS,
    visualPreset: "timer_20",
  }),
  defineCue({
    id: "black_box",
    category: "gameplay",
    title: "Чёрный ящик",
    subtitle: "James Last — Ra-ta-ta",
    hotkey: "KeyX",
    hotkeyLabel: "X",
    variant: "special",
    durationSec: 18,
    visualPreset: "black_box",
  }),

  // Answers (Primary)
  defineCue({
    id: "correct_1",
    category: "answers",
    title: "Правильный ответ №1",
    subtitle: "Gershwin — Rhapsody in Blue (Пауза 1)",
    hotkey: "Digit1",
    hotkeyLabel: "1",
    variant: "correct",
    durationSec: 14,
    visualPreset: "correct",
  }),
  defineCue({
    id: "correct_2",
    category: "answers",
    title: "Правильный ответ №2",
    subtitle: "Max Greger — Keep Swinging Max (Пауза 3)",
    hotkey: "Digit2",
    hotkeyLabel: "2",
    variant: "correct",
    durationSec: 14,
    visualPreset: "correct",
  }),
  defineCue({
    id: "correct_3",
    category: "answers",
    title: "Правильный ответ №3",
    subtitle: "Louis Prima — Sing, Sing, Sing",
    hotkey: "Digit3",
    hotkeyLabel: "3",
    variant: "correct",
    durationSec: 14,
    visualPreset: "correct",
  }),
  defineCue({
    id: "correct_4",
    category: "answers",
    title: "Правильный ответ №4",
    subtitle: "Свинг-отбивка клуба (Пауза 6)",
    hotkey: "Digit4",
    hotkeyLabel: "4",
    variant: "correct",
    durationSec: 14,
    visualPreset: "correct",
  }),
  defineCue({
    id: "wrong_1",
    category: "answers",
    title: "Неправильный ответ №1",
    subtitle: "Bugle Call Rag — саксофон",
    hotkey: "Digit5",
    hotkeyLabel: "5",
    variant: "wrong",
    durationSec: 14,
    visualPreset: "wrong",
  }),
  defineCue({
    id: "wrong_2",
    category: "answers",
    title: "Неправильный ответ №2",
    subtitle: "Тромбон — неверный ответ",
    hotkey: "Digit6",
    hotkeyLabel: "6",
    variant: "wrong",
    durationSec: 14,
    visualPreset: "wrong",
  }),
  defineCue({
    id: "wrong_3",
    category: "answers",
    title: "Неправильный ответ №3",
    subtitle: "Ellington — с пианино",
    hotkey: "Digit7",
    hotkeyLabel: "7",
    variant: "wrong",
    durationSec: 12,
    visualPreset: "wrong",
  }),

  // Specials
  defineCue({
    id: "sector_superblitz",
    category: "specials",
    title: "Сектор Суперблиц / Блиц",
    subtitle: "Glenn Miller — In the Mood",
    hotkey: "KeyS",
    hotkeyLabel: "S",
    variant: "special",
    durationSec: 10,
    visualPreset: "specials",
  }),
  defineCue({
    id: "tea_pause",
    category: "specials",
    title: "Чайная пауза",
    subtitle: "Dave Brubeck — Take Five",
    hotkey: "KeyC",
    hotkeyLabel: "C",
    variant: "default",
    durationSec: 25,
    visualPreset: "specials",
    holdVideoOnEnd: true,
  }),
  defineCue({
    id: "music_pause",
    category: "specials",
    title: "Музыкальная пауза",
    subtitle: "KPM — Set the Night Alight",
    hotkey: "KeyU",
    hotkeyLabel: "U",
    variant: "default",
    durationSec: 25,
    visualPreset: "specials",
    holdVideoOnEnd: true,
  }),

  // Finale
  defineCue({
    id: "win_znatoki",
    category: "finale",
    title: "Победа знатоков",
    subtitle: "Финальные фанфары знатоков",
    hotkey: "KeyW",
    hotkeyLabel: "W",
    variant: "correct",
    durationSec: 20,
    visualPreset: "finale",
  }),
  defineCue({
    id: "win_viewers",
    category: "finale",
    title: "Победа телезрителей",
    subtitle: "Финал в пользу телезрителей",
    hotkey: "KeyL",
    hotkeyLabel: "L",
    variant: "wrong",
    durationSec: 18,
    visualPreset: "finale",
  }),
  defineCue({
    id: "crystal_owl",
    category: "finale",
    title: "Хрустальная сова",
    subtitle: "Награждение лучшего знатока",
    hotkey: "KeyO",
    hotkeyLabel: "O",
    variant: "gold",
    durationSec: 22,
    visualPreset: "finale",
  }),
  defineCue({
    id: "award_fanfare",
    category: "finale",
    title: "Фанфары награждения",
    subtitle: "Вручение призов и спецноминаций",
    hotkey: "KeyF",
    hotkeyLabel: "F",
    variant: "gold",
    durationSec: 13,
    visualPreset: "finale",
    holdVideoOnEnd: true,
  }),
  defineCue({
    id: "credits_macabre",
    category: "finale",
    title: "Финальные титры",
    subtitle: "Только потолочное видео (цикл)",
    hotkey: "KeyD",
    hotkeyLabel: "D",
    variant: "gold",
    durationSec: 24,
    visualPreset: "finale",
    holdVideoOnEnd: true,
    visualOnly: true,
  }),
]);

export const CUE_BY_ID = new Map(CUES.map((cue) => [cue.id, cue]));

export function getCueById(id) {
  return CUE_BY_ID.get(id) ?? null;
}

export function getCuesByCategory() {
  return CATEGORIES.map((category) => ({
    ...category,
    cues: CUES.filter((cue) => cue.category === category.id),
  }));
}
