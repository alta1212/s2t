// Model file -> language codes it recognizes (from the tinyasr web demo).
const MODELS: Record<string, string> = {
  "vi": "vi",
  "en-ru-uk": "en ru uk",
  "en-es-it-pt": "es it pt",
  "fr-de": "fr de",
  "zh": "zh-Hans zh-Hant",
  "yue": "yue",
  "ja": "ja ja-Hira ja-Kana",
  "ko": "ko",
  "th-lo": "th lo",
  "en-km": "km",
  "my": "my",
  "id-ms": "id ms",
  "hi-mr-ur": "hi hi-Deva mr mr-Deva ur",
  "bn": "bn",
  "gu-bn-pa-si-or-as": "gu pa si or as",
  "ta-te-kn-ml": "ta te kn ml",
  "ar": "ar ar-EG ar-Levantine ar-Gulf ar-IQ ar-MA ar-DZ ar-TN ar-LY ar-SD ar-YE ar-MR",
  "fa": "fa",
  "he": "he",
  "ku": "ku-Kurmanji ku-Sorani",
  "tr-az": "tr az",
  "uz": "uz-Latn uz-Latin-Russian uz-Cyrl",
  "kk-ky": "kk ky",
  "tg": "tg",
  "tk": "tk",
  "tt-ba": "tt ba",
  "mn": "mn",
  "pl-cs-sk": "pl cs sk",
  "bg-sr-hr-bs-sl-mk": "bg sr sr_latn hr bs sl mk",
  "nl-sv-no-da-is-af": "nl sv no-Bokmål no-Nynorsk da is af",
  "hu-fi-et": "hu fi et",
  "ro-sq": "ro sq",
  "lt-lv": "lt lv",
  "el": "el",
  "ka-hy": "ka hy",
  "be": "be",
  "am": "am",
};

export interface Language { code: string; name: string; model: string }

const names = new Intl.DisplayNames(["vi"], { type: "language" });
function nameOf(code: string) {
  const [base, ...variant] = code.split(/[-_]/);
  const name = names.of(base) ?? base;
  return variant.length ? `${name} (${variant.join(", ")})` : name;
}

const FIRST = ["vi", "en"];
const rank = (l: Language) => { const i = FIRST.indexOf(l.code); return i < 0 ? FIRST.length : i; };

export const LANGUAGES: Language[] = Object.entries(MODELS)
  .flatMap(([model, codes]) => codes.split(" ").map(code => ({ code, name: nameOf(code), model })))
  .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "vi"));

/** The language for a code from the detector or the browser ("zh", "vi-VN"): exact, else its first variant. */
export function findLanguage(code: string): Language | undefined {
  const base = (c: string) => c.split(/[-_]/)[0];
  const same = LANGUAGES.filter(l => base(l.code) === base(code));
  const main: Record<string, string> = { zh: "zh-Hans", uz: "uz-Latn", no: "no-Bokmål", ku: "ku-Kurmanji", nn: "no-Nynorsk" };
  return LANGUAGES.find(l => l.code === code) ?? LANGUAGES.find(l => l.code === main[base(code)]) ?? same[0];
}
