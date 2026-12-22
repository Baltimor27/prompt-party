import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { baseCards, localizeCard, preserveCardDefaults, t, translateError } from '../i18n.mjs';
import { englishCards } from '../english-cards.mjs';
import { libraryCards } from '../library-cards.mjs';

const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
const cyrillic = /[а-яё]/i;

test('all 125 cards have five distinct English words and keep their original data', () => {
  const cards = [...baseCards, ...libraryCards];
  assert.equal(cards.length, 125);
  assert.equal(englishCards.size, cards.length);
  for (const card of cards) {
    const original = structuredClone(card);
    const en = localizeCard(card, 'en');
    assert.equal(en.id, card.id);
    assert.equal(en.target, card.target);
    assert.equal(en.words.length, 5);
    assert.equal(new Set(en.words).size, 5);
    for (const value of [en.name, ...en.words]) {
      assert.ok(value.trim());
      assert.doesNotMatch(value, cyrillic);
    }
    assert.deepEqual(preserveCardDefaults(card, en, 'en'), original);
    assert.deepEqual(localizeCard(card, 'ru'), original);
    assert.deepEqual(card, original);
  }
});

test('user names, words, images and disabled flags survive display and editing', () => {
  const card = { ...baseCards[0], active: false, name: 'Своя карточка' };
  const display = localizeCard(card, 'en');
  assert.equal(display.name, card.name);
  assert.equal(display.active, false);
  assert.equal(display.words[0], 'cat');
  const saved = preserveCardDefaults(card, { ...display, name: 'Custom' }, 'en');
  assert.deepEqual(saved, { ...card, name: 'Custom' });
  const changed = { ...baseCards[0], words: ['команда'] };
  assert.deepEqual(localizeCard(changed, 'en').words, changed.words);
  const own = { ...card, id: 'my-card' };
  const uploaded = { ...card, target: 'data:image/jpeg;base64,abc' };
  assert.deepEqual(localizeCard(own, 'en'), own);
  assert.deepEqual(localizeCard(uploaded, 'en'), uploaded);
});

test('static HTML labels and dynamic UI keys have English translations', async () => {
  const html = await read('index.html');
  const app = await read('app.js');
  const labels = [
    ...html.split(/<[^>]*>/).map(text => text.trim()),
    ...Array.from(html.matchAll(/(?:aria-label|alt|title|placeholder)="([^"]*)"/g), m => m[1].replaceAll('&#10;', '\n')),
    ...Array.from(app.matchAll(/\btr?\('([^']*)'/g), m => m[1].replaceAll('\\n', '\n')),
  ];
  for (const label of labels.filter(text => cyrillic.test(text))) {
    assert.equal(t(label, 'ru'), label);
    assert.doesNotMatch(t(label, 'en'), cyrillic, label);
  }
});

test('English server errors retain the reset time and backup judge error', () => {
  const message = 'Codex достиг лимита ChatGPT, сброс в 6:41 PM. Проверьте раздел использования в ChatGPT.' +
    ' Запасной судья OpenRouter тоже не ответил: OpenRouter не принял токен. Проверьте токен в настройках.';
  assert.equal(translateError(message, 'ru'), message);
  assert.match(translateError(message, 'en'), /6:41 PM.*OpenRouter.*key/);
  assert.match(translateError('Судья Codex не объяснил оценку.', 'en'), /Codex.*explain/);
});
