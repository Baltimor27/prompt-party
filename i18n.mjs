import { libraryCards } from './library-cards.mjs';
import { englishCards } from './english-cards.mjs';
import { translations } from './english-strings.mjs';

const original = '/assets/original.jpg';
const defaultWords = ['кот', 'ёлка', 'колпак', 'диско-шар', 'рыжий'];
export const baseCards = [
  { id: 'cat', name: 'Кот у ёлки', target: original, words: defaultWords },
  { id: 'penguin', name: 'Пингвин за рулём', target: '/assets/penguin.jpg', words: ['пингвин', 'автобус', 'шарф', 'снег', 'водитель'] },
  { id: 'snowman', name: 'Снеговик на кухне', target: '/assets/snowman.jpg', words: ['снеговик', 'кухня', 'блины', 'сковорода', 'морковь'] },
  { id: 'rocket', name: 'Мандариновая ракета', target: '/assets/rocket.jpg', words: ['мандарин', 'ракета', 'космос', 'луна', 'звезда'] },
  { id: 'raccoon', name: 'Енот в сугробе', target: '/assets/raccoon.jpg', words: ['енот', 'лыжи', 'снег', 'подарок', 'шапка'] },
];

const originals = new Map([...baseCards, ...libraryCards].map(card => [card.id, card]));
const preference = 'prompt-party-language';

function readLanguage() {
  try {
    return globalThis.localStorage?.getItem(preference) === 'en' ? 'en' : 'ru';
  } catch {
    return 'ru';
  }
}

// Each tab keeps its own language until it reloads. Changing another tab must not
// switch the labels or change how a turn in progress is processed.
const language = readLanguage();
export const getLanguage = () => language;

export function rememberLanguage(value) {
  try {
    localStorage.setItem(preference, value === 'en' ? 'en' : 'ru');
    return true;
  } catch {
    return false;
  }
}

export function t(text, locale = language) {
  return locale === 'en' && Object.hasOwn(translations, text) ? translations[text] : text;
}

export function tr(template, ...args) {
  return t(template).replace(/\{(\d+)\}/g, (_, i) => String(args[i]));
}

// Only run once on static HTML, before the game restores or renders user data.
export function translatePage(doc) {
  doc.documentElement.lang = language;
  if (language === 'ru') return;
  const nodes = doc.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  while (nodes.nextNode()) {
    const node = nodes.currentNode;
    const label = node.data.trim();
    if (label) node.data = node.data.replace(label, () => t(label));
  }
  for (const attr of ['aria-label', 'title', 'alt', 'placeholder']) {
    for (const element of doc.querySelectorAll('[' + attr + ']')) {
      element.setAttribute(attr, t(element.getAttribute(attr)));
    }
  }
}

// The Windows helper emits English messages, the macOS helper emits Russian.
const windowsErrors = new Map([
  ['Cannot create activation event.', 'Не удалось подготовить запись приложения.'],
  ['Application audio activation timed out.', 'Подключение звука приложения заняло слишком много времени.'],
  ['Application changed. Refresh the list and select it again.', 'Приложение изменилось. Обновите список и выберите его заново.'],
  ['Cannot create sample event.', 'Не удалось подготовить аудиовход.'],
  ['Sample event failed.', 'Ошибка чтения аудио.'],
  ['No audio from this application. Check the source and try again.', 'Приложение не передало звук. Проверьте источник и повторите.'],
  ['Invalid arguments.', 'Неверные параметры записи.'],
  ['Refresh the application list and select a running process.', 'Обновите список и выберите запущенное приложение.'],
]);

export function translateError(message, locale = language) {
  if (!message) return message;
  if (locale === 'ru') {
    return windowsErrors.get(message) ?? message.replace(/^Windows process audio error /, 'Ошибка записи приложения в Windows ');
  }
  const nativeError = message.match(/^(.+) (\(-?\d+\)\.)$/);
  if (nativeError && Object.hasOwn(translations, nativeError[1])) {
    return t(nativeError[1], locale) + ' ' + nativeError[2];
  }
  const direct = t(message, locale);
  if (direct !== message) return direct;
  // Some server errors include a reset time or an additional judge failure.
  let result = message;
  for (const part of ['Судья Codex', 'Судья OpenRouter', ' Запасной судья OpenRouter тоже не ответил: ', 'Codex достиг лимита ChatGPT', ', сброс в ', ', сброс через ',
    '. Проверьте раздел использования в ChatGPT.', ' вернул некорректную оценку.', ' не объяснил оценку.', ' не завершил проверку запрещённых слов.']) {
    result = result.replace(part, t(part, locale));
  }
  if (/[а-яё]/i.test(result)) {
    const joined = message.split(' Запасной судья OpenRouter тоже не ответил: ');
    if (joined.length > 1) return joined.map(part => translateError(part, locale)).join(t(' Запасной судья OpenRouter тоже не ответил: ', locale));
    return t('Не удалось выполнить запрос. Проверьте подключение и повторите.', locale);
  }
  return result;
}

const sameWords = (a, b) => a.length === b.length && a.every((word, i) => word === b[i]);

// The saved library is canonical. Translate only fields that still match the
// shipped card. Never infer identity from a title or a user-uploaded image.
export function localizeCard(card, locale = language) {
  if (!card || locale !== 'en') return card;
  const source = originals.get(card.id);
  const english = englishCards.get(card.id);
  if (!source || !english || source.target !== card.target) return card;
  return {
    ...card,
    name: card.name === source.name ? english.name : card.name,
    words: sameWords(card.words, source.words) ? english.words.slice() : card.words,
  };
}

// Editing the title in English must not persist the translated default word list.
export function preserveCardDefaults(originalCard, edited, locale = language) {
  if (!originalCard) return edited;
  const visible = localizeCard(originalCard, locale);
  return {
    ...edited,
    name: edited.name === visible.name ? originalCard.name : edited.name,
    words: sameWords(edited.words, visible.words) ? originalCard.words : edited.words,
  };
}
