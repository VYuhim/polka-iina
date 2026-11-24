const { readPreference } = require("./library.js");

const AUDIO_CHOICES_PREF = "collectionAudio";

function isTrackIndex(tracks, index) {
  return Number.isInteger(index) && index >= 0 && index < tracks.length;
}

function isAudioTrackList(tracks) {
  return Array.isArray(tracks) && tracks.every(track => typeof track?.title === "string" && typeof track.lang === "string");
}

function readAudioChoices(preferences) {
  const saved = readPreference(preferences, AUDIO_CHOICES_PREF, []);
  const audio = new Map();
  for (const entry of Array.isArray(saved) ? saved : []) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
    const [key, value] = entry;
    const tracks = value?.tracks;
    if (!isAudioTrackList(tracks)) continue;
    const index = value.selectedIndex;
    audio.set(key, { tracks, selectedIndex: isTrackIndex(tracks, index) ? index : null });
  }
  return audio;
}

function titleKey(title) {
  return title.trim().replace(/\s+/gu, " ").normalize("NFC").toLowerCase();
}

// Equivalent ISO 639-1/639-2 codes (including bibliographic variants).
// Do not apply CLDR aliases such as cmn -> zh or drop region/script subtags.
const languageAliases = new Map([
  ["ara", "ar"], ["bel", "be"], ["bul", "bg"], ["ces", "cs"], ["cze", "cs"],
  ["dan", "da"], ["deu", "de"], ["ger", "de"], ["ell", "el"], ["gre", "el"],
  ["eng", "en"], ["est", "et"], ["fas", "fa"], ["per", "fa"], ["fin", "fi"],
  ["fra", "fr"], ["fre", "fr"], ["heb", "he"], ["hin", "hi"], ["hrv", "hr"],
  ["hun", "hu"], ["ind", "id"], ["ita", "it"], ["jpn", "ja"], ["kaz", "kk"],
  ["kor", "ko"], ["lav", "lv"], ["lit", "lt"], ["nld", "nl"], ["dut", "nl"],
  ["nno", "nn"], ["nob", "nb"], ["nor", "no"], ["pol", "pl"], ["por", "pt"], ["ron", "ro"], ["rum", "ro"],
  ["rus", "ru"], ["slk", "sk"], ["slo", "sk"], ["slv", "sl"], ["spa", "es"],
  ["srp", "sr"], ["swe", "sv"], ["tha", "th"], ["tur", "tr"], ["ukr", "uk"],
  ["vie", "vi"], ["zho", "zh"], ["chi", "zh"],
]);

function languageKey(lang) {
  const [base, ...subtags] = lang.trim().toLowerCase().split("-");
  if (!base || base === "und") return "";
  return [languageAliases.get(base) ?? base, ...subtags].join("-");
}

function appendAudioTracks(known, found) {
  const titles = new Map();
  function languagesFor(track) {
    const key = titleKey(track.title);
    if (!titles.has(key)) titles.set(key, { title: track.title, languages: new Set() });
    return titles.get(key);
  }
  for (const track of known) languagesFor(track).languages.add(languageKey(track.lang));
  const added = [];
  for (const track of found) {
    if (!titleKey(track.title)) continue; // Unnamed tracks only identify a position in one episode.
    const { title, languages } = languagesFor(track);
    const lang = languageKey(track.lang);
    if (languages.has(lang)) continue;
    languages.add(lang);
    added.push({ title, lang: track.lang });
  }
  return added.length ? [...known, ...added] : known;
}

function matchingTrack(tracks, choice) {
  const title = titleKey(choice?.title ?? "");
  if (!title) return null;
  let matches = tracks.filter(track => titleKey(track.title) === title);
  const lang = languageKey(choice.lang);
  if (matches.length > 1 && lang) {
    matches = matches.filter(track => languageKey(track.lang) === lang);
  }
  return matches.length === 1 ? matches[0] : null;
}

function audioTrackIndex(tracks, track) {
  const title = titleKey(track.title);
  if (!title) return -1;
  const lang = languageKey(track.lang);
  return tracks.findIndex(candidate => titleKey(candidate.title) === title && languageKey(candidate.lang) === lang);
}

function localizedLanguage(lang) {
  const code = languageKey(lang);
  if (!code) return "Язык не указан";
  let label = code;
  try {
    label = new Intl.DisplayNames("ru", { type: "language" }).of(code) ?? code;
  } catch { /* Keep an unrecognised file tag. */ }
  return label.charAt(0).toLocaleUpperCase("ru") + label.slice(1);
}

function audioFallbackNotice(choice, first) {
  const sameTitle = first.title && titleKey(choice.title) === titleKey(first.title);
  const requested = sameTitle ? `${choice.title} · ${localizedLanguage(choice.lang)}` : (choice.label ?? choice.title);
  const replacement = sameTitle ? `${first.title} · ${localizedLanguage(first.lang)}` : (first.title || "Озвучка №1");
  return `${requested} недоступна в этой серии. Включена озвучка «${replacement}».`;
}

module.exports = {
  AUDIO_CHOICES_PREF, appendAudioTracks, audioTrackIndex, isAudioTrackList, isTrackIndex, readAudioChoices, matchingTrack, audioFallbackNotice,
};
