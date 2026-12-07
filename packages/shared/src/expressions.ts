export const contextKeys = [
  'persistence',
  'plans',
  'preparation',
  'progress',
  'time',
  'interests',
  'understanding',
  'choices',
  'feelings',
  'arrangements',
  'agreement',
  'conversation',
  'routine',
  'everyday',
] as const;
export type ContextKey = (typeof contextKeys)[number];
export type ExpressionStatus = 'active' | 'paused';
export type ExpressionRef = { id: string; phrase: string };
export type UsageHit = {
  expressionId: string;
  phrase: string;
  messageId: string;
  mode: 'spontaneous' | 'lifebuoy_assisted';
};
export type ExpressionSource = {
  sessionId: string;
  messageId: string;
  original: string;
  sentence: string;
  partner: string;
};
export type SavedExpression = ExpressionRef & {
  status: ExpressionStatus;
  contextZh: string;
  contextEn: string;
  sources: ExpressionSource[];
};
export type BookStats = { count: number; unlocked: boolean };
export type ExpressionBook = BookStats & {
  items: SavedExpression[];
  trialAvailable: boolean;
  optedIn: boolean;
};

const englishWord = /[A-Za-z]+(?:['’\-][A-Za-z]+)*/g;
export function phraseKey(text: string) {
  return text.trim().toLowerCase().replaceAll('’', "'").replace(/\s+/g, ' ');
}
export function validPhrase(text: string) {
  const words = text.match(englishWord);
  return !!words && words.length <= 4 && text.length <= 80 && phraseKey(words.join(' ')) === phraseKey(text);
}
const irregular: Record<string, string> = {
  give: 'gave given giving',
  take: 'took taken taking',
  come: 'came coming',
  go: 'went gone goes',
  get: 'got gotten getting',
  run: 'ran running',
  do: 'did done does doing',
  make: 'made making',
  keep: 'kept',
  feel: 'felt',
  find: 'found',
  put: 'putting',
  have: 'had has having',
  be: 'am is are was were been being',
  catch: 'caught',
  think: 'thought',
  bring: 'brought',
  leave: 'left',
  hold: 'held',
  hang: 'hung',
  let: 'letting',
  set: 'setting',
  sit: 'sat sitting',
  see: 'saw seen seeing',
  say: 'said',
  speak: 'spoke spoken',
  break: 'broke broken',
  meet: 'met',
  write: 'wrote written writing',
  try: 'tried tries trying',
  stop: 'stopped stopping',
};
function forms(word: string) {
  const special = Object.hasOwn(irregular, word) ? irregular[word].split(' ') : [];
  const ies = /[^aeiou]y$/.test(word);
  const thirdPerson = /(?:s|x|z|ch|sh|o)$/.test(word)
    ? word + 'es'
    : ies
      ? word.slice(0, -1) + 'ies'
      : word + 's';
  const variants = new Set([word, thirdPerson, ...special]);
  if (!special.length)
    variants.add(ies ? word.slice(0, -1) + 'ied' : word + (word.endsWith('e') ? 'd' : 'ed'));
  if (!special.some((form) => form.endsWith('ing')))
    variants.add((word.endsWith('e') && !word.endsWith('ee') ? word.slice(0, -1) : word) + 'ing');
  return variants;
}
// Return an actual span of the utterance. Adjacent English tokens must also
// be adjacent in the source; never match across a Chinese word or a sentence.
export function phraseSpan(utterance: string, phrase: string): { start: number; end: number } | undefined {
  if (!validPhrase(phrase)) return;
  const wanted = phraseKey(phrase).split(' ');
  const first = forms(wanted[0]);
  const words = Array.from(utterance.matchAll(englishWord));
  for (let i = 0; i + wanted.length <= words.length; i++) {
    if (!first.has(phraseKey(words[i][0]))) continue;
    const start = words[i].index!;
    const last = words[i + wanted.length - 1];
    const end = last.index! + last[0].length;
    const actual = phraseKey(utterance.slice(start, end)).split(' ');
    if (
      actual.length === wanted.length &&
      first.has(actual[0]) &&
      wanted.slice(1).every((w, j) => actual[j + 1] === w)
    )
      return { start, end };
  }
}
