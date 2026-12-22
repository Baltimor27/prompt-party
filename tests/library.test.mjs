import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { libraryCards, mergeLibraryCards } from '../library-cards.mjs';

test('120 уникальных карточек, JPEG, пять разных слов и промпт', async () => {
  const prompts = await readFile(new URL('../docs/LIBRARY_PROMPTS.md', import.meta.url), 'utf8');
  assert.equal(libraryCards.length, 120);
  for (const [index, card] of libraryCards.entries()) {
    assert.equal(card.id, 'ny-' + String(index + 1).padStart(3, '0'));
    assert.equal(card.words.length, 5);
    assert.equal(new Set(card.words.map(word => word.trim().toLowerCase())).size, 5);
    assert.ok(prompts.includes(card.id + ' — ' + card.name), card.id);
    const jpeg = await readFile(new URL('..' + card.target, import.meta.url));
    assert.deepEqual([...jpeg.subarray(0, 3)], [255, 216, 255]);
  }
});

test('миграция сохраняет порядок и правки, не воскрешает удалённые карточки', () => {
  const custom = { id: 'my-card', name: 'Проба', words: [], target: 'data:image/jpeg;base64,/9j/' };
  const changed = { ...libraryCards[1], active: false, name: 'Своё имя' };
  const saved = [custom, changed, { id: 'ny-124' }, { id: 'old', target: '/assets/library/ny-140.jpg' }];
  const first = mergeLibraryCards(saved, ['ny-001', 'ny-002', 'ny-124']);
  assert.deepEqual(first.cards.slice(0, 2), [custom, changed]);
  assert.equal(first.cards.length, 120);
  assert.ok(!first.cards.some(c => c.id === 'ny-001'));
  assert.ok(!first.seededLibraryIds.includes('ny-124'));
  assert.deepEqual(mergeLibraryCards(first.cards, first.seededLibraryIds), first);
  assert.equal(mergeLibraryCards([], undefined).cards.length, 120);
});
