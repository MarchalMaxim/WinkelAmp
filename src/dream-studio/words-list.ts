/// <reference types="vite/client" />
// lab/dream-words.json, bundled by Vite. Browser only.
import wordsJson from '/lab/dream-words.json?raw';
import { parseWords, type DreamWords } from './words';

export const WORDS: DreamWords = parseWords(wordsJson);
