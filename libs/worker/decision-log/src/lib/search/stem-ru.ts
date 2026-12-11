/**
 * The Snowball Russian stemmer (snowballstem.org/algorithms/russian), ported from its `russian.sbl` (BSD licence) for
 * the decision log's search (#1327): FTS5's `porter` stems English only, so Russian word forms are folded here, on the
 * stored text and on the query alike. Input is one lower-case Cyrillic word with `ё` already folded to `е`; anything
 * else comes back unchanged.
 *
 * Snowball semantics kept on purpose: every ending is searched in RV (after the first vowel), `among` takes the
 * longest matching ending and fails when that ending's condition fails (it never falls back to a shorter one), and a
 * reflexive ending removed before an ending that is then not found stays removed.
 */

const VOWELS = new Set('аеиоуыэюя');

const PERFECTIVE_GERUND_1 = ['в', 'вши', 'вшись'];
const PERFECTIVE_GERUND_2 = ['ив', 'ивши', 'ившись', 'ыв', 'ывши', 'ывшись'];
const ADJECTIVE = [
  'ее',
  'ие',
  'ые',
  'ое',
  'ими',
  'ыми',
  'ей',
  'ий',
  'ый',
  'ой',
  'ем',
  'им',
  'ым',
  'ом',
  'его',
  'ого',
  'ему',
  'ому',
  'их',
  'ых',
  'ую',
  'юю',
  'ая',
  'яя',
  'ою',
  'ею',
];
const PARTICIPLE_1 = ['ем', 'нн', 'вш', 'ющ', 'щ'];
const PARTICIPLE_2 = ['ивш', 'ывш', 'ующ'];
const REFLEXIVE = ['ся', 'сь'];
const VERB_1 = [
  'ла',
  'на',
  'ете',
  'йте',
  'ли',
  'й',
  'л',
  'ем',
  'н',
  'ло',
  'но',
  'ет',
  'ют',
  'ны',
  'ть',
  'ешь',
  'нно',
];
const VERB_2 = [
  'ила',
  'ыла',
  'ена',
  'ейте',
  'уйте',
  'ите',
  'или',
  'ыли',
  'ей',
  'уй',
  'ил',
  'ыл',
  'им',
  'ым',
  'ен',
  'ило',
  'ыло',
  'ено',
  'ят',
  'ует',
  'уют',
  'ит',
  'ыт',
  'ены',
  'ить',
  'ыть',
  'ишь',
  'ую',
  'ю',
];
const NOUN = [
  'а',
  'ев',
  'ов',
  'ие',
  'ье',
  'е',
  'иями',
  'ями',
  'ами',
  'еи',
  'ии',
  'и',
  'ией',
  'ей',
  'ой',
  'ий',
  'й',
  'иям',
  'ям',
  'ием',
  'ем',
  'ам',
  'ом',
  'о',
  'у',
  'ах',
  'иях',
  'ях',
  'ы',
  'ь',
  'ию',
  'ью',
  'ю',
  'ия',
  'ья',
  'я',
];
const DERIVATIONAL = ['ост', 'ость'];
const SUPERLATIVE = ['ейш', 'ейше'];

const CYRILLIC_WORD = /^[а-яё]+$/u;

/** An ending found by `among`: which group it belongs to and where it starts. */
interface Found {
  readonly group: 1 | 2;
  readonly start: number;
}

class Word {
  private text: string;
  /** RV: the region after the first vowel; every ending must lie in it. */
  private readonly rv: number;
  /** R2, as Snowball defines it. */
  private readonly r2: number;

  constructor(word: string) {
    this.text = word;
    const length = word.length;
    const pastVowel = (from: number): number => {
      for (let index = from; index < length; index += 1) {
        if (VOWELS.has(word.charAt(index))) {
          return index + 1;
        }
      }
      return length;
    };
    const pastConsonant = (from: number): number => {
      for (let index = from; index < length; index += 1) {
        if (!VOWELS.has(word.charAt(index))) {
          return index + 1;
        }
      }
      return length;
    };
    this.rv = pastVowel(0);
    this.r2 = pastConsonant(pastVowel(pastConsonant(this.rv)));
  }

  get value(): string {
    return this.text;
  }

  /** The longest of `group1`/`group2` the word ends with inside RV, or `null`. */
  private among(group1: readonly string[], group2: readonly string[] = []): Found | null {
    let found: Found | null = null;
    const groups: readonly (readonly [readonly string[], 1 | 2])[] = [
      [group1, 1],
      [group2, 2],
    ];
    for (const [endings, group] of groups) {
      for (const ending of endings) {
        const start = this.text.length - ending.length;
        if ((found === null || start < found.start) && start >= this.rv && this.text.endsWith(ending)) {
          found = { group, start };
        }
      }
    }
    return found;
  }

  /** Group 1 endings stand only after `а` or `я`, itself inside RV, which stays. */
  private isAfterAOrYa(start: number): boolean {
    const before = this.text.charAt(start - 1);
    return start - 1 >= this.rv && (before === 'а' || before === 'я');
  }

  private cut(start: number): void {
    this.text = this.text.slice(0, start);
  }

  /** `among` then delete: a group 1 ending only after `а`/`я`, a group 2 ending always. */
  private removeEnding(group1: readonly string[], group2: readonly string[] = []): boolean {
    const found = this.among(group1, group2);
    if (found === null || (found.group === 1 && !this.isAfterAOrYa(found.start))) {
      return false;
    }
    this.cut(found.start);
    return true;
  }

  private removeAdjectival(): boolean {
    if (!this.removeEnding([], ADJECTIVE)) {
      return false;
    }
    this.removeEnding(PARTICIPLE_1, PARTICIPLE_2);
    return true;
  }

  step1(): void {
    if (this.removeEnding(PERFECTIVE_GERUND_1, PERFECTIVE_GERUND_2)) {
      return;
    }
    this.removeEnding([], REFLEXIVE);
    if (!this.removeAdjectival() && !this.removeEnding(VERB_1, VERB_2)) {
      this.removeEnding([], NOUN);
    }
  }

  step2(): void {
    if (this.text.endsWith('и') && this.text.length - 1 >= this.rv) {
      this.cut(this.text.length - 1);
    }
  }

  step3(): void {
    const found = this.among(DERIVATIONAL);
    if (found !== null && found.start >= this.r2) {
      this.cut(found.start);
    }
  }

  step4(): void {
    const found = this.among([...SUPERLATIVE, 'н', 'ь']);
    if (found === null) {
      return;
    }
    const ending = this.text.slice(found.start);
    if (ending === 'ь') {
      this.cut(found.start);
      return;
    }
    if (ending !== 'н') {
      this.cut(found.start);
    }
    if (this.text.endsWith('нн') && this.text.length - 2 >= this.rv) {
      this.cut(this.text.length - 1);
    }
  }
}

/** The Snowball stem of one Russian word; any other word is returned as it is. */
export function stemRu(word: string): string {
  if (!CYRILLIC_WORD.test(word)) {
    return word;
  }
  const stemmed = new Word(word.replaceAll('ё', 'е'));
  stemmed.step1();
  stemmed.step2();
  stemmed.step3();
  stemmed.step4();
  return stemmed.value;
}
