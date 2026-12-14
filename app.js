// Heimkino als Handy-App im Stil eines alten Kinos: Leuchtschrift über der Bühne, Poster in Goldrahmen,
// Detailseite mit Beschreibung, IMDb-Bewertung, FSK, Trailer, Besetzung und ähnlichen Filmen, Suche mit
// Genres, Abspielen mit Weiterschauen. Alles kommt direkt aus OneDrive, die Filmdaten aus
// "heimkino-katalog.json" (erzeugt auf dem Laptop von scripts/film-infos.js).
import { AuthError, canSilentLogin, completeLogin, hasSession, isConfigured, login, logout, onSessionChange } from './auth.js?v=5a5d459356';
import { announce, h } from './dom.js?v=5a5d459356';
import { NBSP, formatBytes, formatDuration, initialOf, resolutionLabel } from './format.js?v=5a5d459356';
import { LibraryAccessDenied, SignInNeeded, demo, oneDrive } from './sources.js?v=5a5d459356';
import { allProgress, clearProgress, configureProgress, getProgress, isFinished, isResumable, rememberQuality, saveProgress, watchedItems } from './progress.js?v=5a5d459356';
import { configureTitleAliases, hideContinue, isHidden, isSaved, restoreContinue, savedKeys, seenOverride, setSeen, toggleSaved } from './library-state.js?v=5a5d459356';
import { mountBoard } from './board-view.js?v=5a5d459356';
import { homeServer } from './home-server.js?v=5a5d459356';
import { mergeLibraries } from './home-library.js?v=5a5d459356';
import { mountHomeServer } from './home-server-view.js?v=5a5d459356';
import { restoreHomeSession, forgetHomeSession } from './home-session.js?v=5a5d459356';

const view = document.getElementById('view');
const tabLinks = [...document.querySelectorAll('.tabs__link')];

// Vorspann (Vorhang auf): läuft von selbst ab, ein Tippen überspringt ihn
const intro = document.querySelector('.intro');
if (intro) {
  intro.addEventListener('animationend', (event) => {
    if (event.target === intro) intro.remove();
  });
  intro.addEventListener('click', () => intro.remove());
}

const MODE_KEY = 'heimkino-handy:v1:mode';
const CACHE_KEY = 'heimkino-handy:v4:library';
const WEB_VERSION = '5a5d459356';
const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

const state = {
  source: null,
  library: null, // { items, missing, meta, at }
  titles: [],
  account: '',
  error: null,
  loading: false,
  route: { name: 'library' },
  listHash: '#/', // wohin "Zurück" auf der Detailseite führt: Startseite oder die letzte Suche
  teardown: null,
  savePlayback: null,
  renderId: 0,
  sessionId: 0,
  listNotice: null,
};

// ---------- Kleine Helfer ----------

function storageGet(storage, key) {
  try {
    return window[storage].getItem(key);
  } catch {
    return null;
  }
}

function storageSet(storage, key, value) {
  try {
    if (value === null) window[storage].removeItem(key);
    else window[storage].setItem(key, value);
  } catch {
    // Speicher gesperrt: geht auch ohne
  }
}

const PLAY_ICON = () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M7 4.5v15l13-7.5z');
  path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
};

const SEARCH_ICON = () => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'searchbox__icon');
  for (const [tag, attrs] of [['circle', { cx: 11, cy: 11, r: 6.5 }], ['path', { d: 'm16 16 4.5 4.5' }]]) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    el.setAttribute('fill', 'none');
    el.setAttribute('stroke', 'currentColor');
    el.setAttribute('stroke-width', '2');
    el.setAttribute('stroke-linecap', 'round');
    svg.append(el);
  }
  return svg;
};

function button(label, onclick, kind = '') {
  return h('button', { class: `btn ${kind}`.trim(), type: 'button', onclick, text: label });
}

function linkButton(label, href, kind = '', icon = null) {
  return h('a', { class: `btn ${kind}`.trim(), href }, icon, h('span', { text: label }));
}

function stateBlock({ title, text, actions = [] }) {
  return h('div', { class: 'page' }, h('div', { class: 'container' }, h('div', { class: 'state' }, h('h1', { text: title }), h('p', { text }), actions.length > 0 && h('div', { class: 'actions' }, actions))));
}

function panel({ title, text, actions = [], tone }) {
  return h('div', { class: 'panel', dataset: tone ? { tone } : {} }, h('h2', { text: title }), h('p', { text }), actions.length > 0 && h('div', { class: 'panel__actions' }, actions));
}

// Bildfläche mit Anfangsbuchstaben als Ersatz, falls das Bild fehlt oder nicht lädt
function art(src, label, { className = 'art', alt = '', eager = false } = {}, ...extra) {
  return h(
    'div',
    { class: className },
    h('span', { class: 'art__initial', 'aria-hidden': 'true', text: label }),
    src && h('img', { src, alt, loading: eager ? 'eager' : 'lazy', decoding: 'async', referrerpolicy: 'no-referrer', onerror: (event) => event.target.remove() }),
    ...extra,
  );
}

// Goldener Bilderrahmen um ein Bild (frame.svg als border-image)
function framed(content, className = '', attrs = {}) {
  return h('div', { class: `frame ${className}`.trim(), ...attrs }, content);
}

// Leuchtschrift über der Bühne. Auf der Startseite ist sie die Hauptüberschrift.
function signHead({ heading = false } = {}) {
  return h(
    'header',
    { class: 'marquee-head' },
    h('div', { class: 'valance', 'aria-hidden': 'true' }),
    h('div', { class: 'sign' }, h(heading ? 'h1' : 'p', { class: 'sign__neon', text: 'Heimkino' })),
  );
}

function meter(progress) {
  if (!isResumable(progress)) return null;
  const bar = h('span');
  bar.style.setProperty('--p', String(Math.min(1, progress.t / progress.d)));
  return h('div', { class: 'meter', 'aria-hidden': 'true' }, bar);
}

const number = (value, digits = 1) => value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });

function runtimeLabel(minutes) {
  if (!(minutes >= 0.5)) return '';
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  return hours > 0 ? `${hours}${NBSP}Std.${rest ? ` ${rest}${NBSP}Min.` : ''}` : `${rest}${NBSP}Min.`;
}

function votesLabel(votes) {
  if (!votes) return '';
  return votes >= 1000 ? `${Math.round(votes / 1000).toLocaleString('de-DE')}${NBSP}Tsd. Stimmen` : `${votes} Stimmen`;
}

function ratingItem(meta, { long = false } = {}) {
  if (meta?.imdbRating) {
    return h('li', { class: 'rating' }, `IMDb ${number(meta.imdbRating)}`, long && meta.imdbVotes ? h('span', { text: ` (${votesLabel(meta.imdbVotes)})` }) : null);
  }
  if (meta?.tmdbRating) return h('li', { class: 'rating' }, `TMDB ${number(meta.tmdbRating)}`);
  return null;
}

// ---------- Titel (Film oder Serie) ----------

function buildTitles(library) {
  const map = new Map();
  for (const item of library.items) {
    let title = map.get(item.metaKey);
    if (!title) {
      const candidates = [item.metaKey, ...(item.legacyMetaKeys ?? [])].map((key) => library.meta?.[key]).filter(Boolean);
      const meta = (item.query?.kind === 'tv' ? candidates.find((candidate) => candidate.kind === 'tv') : candidates[0]) ?? null;
      const kind = item.query?.kind === 'tv' ? 'tv' : (meta?.kind ?? 'movie');
      // Ohne Filmdaten: Name aus dem Ordner, das Jahr steht getrennt daneben
      const fallbackName = kind === 'tv' ? (item.query?.name ?? item.collection) : (item.query?.name || item.title);
      title = { key: item.metaKey, aliases: [], meta, kind, items: [], fallbackName, fallbackYear: item.query?.year ?? null, added: 0 };
      map.set(item.metaKey, title);
    }
    title.items.push(item);
    title.aliases.push(...(item.legacyMetaKeys ?? []).filter((key) => !title.aliases.includes(key)));
    title.added = Math.max(title.added, Date.parse(item.modified ?? '') || 0);
  }
  const titles = [...map.values()];
  for (const t of titles) {
    t.name = t.meta?.title ?? t.fallbackName;
    t.year = t.meta?.year ?? t.fallbackYear;
    t.items.sort((a, b) => (a.query?.season ?? 0) - (b.query?.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0) || collator.compare(a.title, b.title));
  }
  return titles.sort((a, b) => collator.compare(a.name, b.name));
}

const titleByKey = (key) => state.titles.find((t) => t.key === key || t.aliases?.includes(key));
const titleOfItem = (item) => state.titles.find((t) => t.key === item.metaKey);
const posterOf = (t) => t.meta?.poster ?? t.items[0]?.thumb ?? null;
const backdropOf = (t) => t.meta?.backdrop ?? t.items[0]?.thumb ?? null;

function episodeMeta(t, item) {
  if (t.kind !== 'tv' || item.episode === null) return null;
  return t.meta?.seasons?.[item.query?.season ?? 1]?.episodes?.[item.episode] ?? null;
}

// Beide Abspieladressen bleiben erreichbar, ihre Sehposition ist gemeinsam.
const withHd = (items) => items.flatMap((i) => (i.hd ? [i, { ...i, ...i.hd, hd: null, isHd: true, base: i }] : [i]));
const hdVersion = (item) => (item.hd ? { ...item, ...item.hd, hd: null, isHd: true, base: item } : null);

function playLabel(t, item, progress) {
  if (itemSeen(item)) return `Erneut abspielen${item.isHd ? ' in HD' : ''}`;
  if (isResumable(progress)) return `Weiter ab ${formatDuration(progress.t)}${item.isHd ? ' in HD' : ''}`;
  if (t.kind === 'tv' && item.episode !== null) return `Folge ${item.episode} abspielen`;
  return 'Abspielen';
}

function episodeLabel(t, item) {
  const em = episodeMeta(t, item);
  if (item.episode === null) return item.title;
  return em?.title ? `${item.episode}. ${em.title}` : `Folge ${item.episode}`;
}

// Was "Abspielen" startet: angefangenes Video, sonst die erste nicht gesehene Folge, sonst das erste.
function nextItemOf(t) {
  const progress = allProgress();
  const started = watchedItems(t.items).find((i) => !itemSeen(i) && isResumable(progress[i.id]));
  if (started) return started;
  return t.items.find((i) => !itemSeen(i)) ?? t.items[0];
}

function itemSeen(item) {
  return seenOverride(item) ?? isFinished(getProgress(item.id));
}

function continuedItems(items) {
  return watchedItems(items).filter((item) => !isHidden(item) && !itemSeen(item) && isResumable(getProgress(item.id)));
}

function listNotice() {
  const notice = state.listNotice;
  return notice && h('div', { class: 'notice container list-notice', role: 'status' },
    h('span', { text: notice.text }), button('Rückgängig', () => {
      notice.undo(); state.listNotice = null; render(); announce('Änderung rückgängig gemacht.');
    }, 'btn--small btn--quiet'));
}

function removeContinueItem(item) {
  hideContinue(item);
  state.listNotice = { text: 'Aus Weitersehen entfernt. Deine Sehposition bleibt gespeichert.', undo: () => restoreContinue(item) };
  render();
  announce(state.listNotice.text);
}

function seenButton(item) {
  const seen = itemSeen(item);
  return button(seen ? 'Als ungesehen markieren' : 'Als gesehen markieren', () => {
    const previous = seenOverride(item);
    setSeen(item, !seen);
    state.listNotice = { text: seen ? 'Als ungesehen markiert.' : 'Als gesehen markiert.', undo: () => setSeen(item, previous) };
    render(); announce(state.listNotice.text);
  }, 'btn--small btn--quiet');
}

function saveButton(t, compact = false) {
  const label = (saved, small = compact) => small ? (saved ? '✓ Gemerkt' : '+ Merken') : (saved ? '✓ Auf meiner Liste' : '+ Meine Liste');
  const saved = isSaved(t.key);
  return h('button', { type: 'button', class: `btn btn--quiet${compact ? ' btn--small card-save' : ''}`,
    dataset: { saveKey: t.key, compact: String(compact) },
    'aria-pressed': String(saved), 'aria-label': `${label(saved)}: ${t.name}`,
    text: label(saved), onclick: (event) => {
      const active = toggleSaved(t.key);
      if (state.route.name === 'watchlist' && !active) {
        renderCollection('watchlist', state.renderId).then(() => document.getElementById('collection-heading')?.focus());
      } else {
        for (const target of document.querySelectorAll('[data-save-key]')) {
          if (target.dataset.saveKey !== t.key) continue;
          const text = label(active, target.dataset.compact === 'true');
          target.textContent = text;
          target.setAttribute('aria-pressed', String(active));
          target.setAttribute('aria-label', `${text}: ${t.name}`);
        }
      }
      announce(active ? `${t.name} wurde gemerkt.` : `${t.name} wurde aus Meine Liste entfernt.`);
    } });
}

// ---------- Adresse ----------

function parseRoute() {
  const hash = window.location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = hash.split('?');
  const params = new URLSearchParams(query);
  const watch = /^\/watch\/(.+)$/.exec(path);
  if (watch) return { name: 'watch', id: decodeURIComponent(watch[1]) };
  const title = /^\/title\/(.+)$/.exec(path);
  if (title) return { name: 'title', key: decodeURIComponent(title[1]) };
  if (path === '/suchen' || params.get('q')) return { name: 'search', q: params.get('q') ?? '', genre: params.get('genre') ?? '' };
  if (path === '/profil') return { name: 'profile' };
  if (path === '/filmwuensche') return { name: 'board' };
  if (path === '/meine-liste') return { name: 'watchlist' };
  if (path === '/weitersehen') return { name: 'continue' };
  return { name: 'library' };
}

function searchHash({ q = '', genre = '' } = {}) {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (genre) params.set('genre', genre);
  const query = params.toString();
  return query ? `#/suchen?${query}` : '#/suchen';
}
const titleHash = (key) => `#/title/${encodeURIComponent(key)}`;
const watchHash = (id) => `#/watch/${encodeURIComponent(id)}`;

// Die Leiste unten zeigt, wo man ist. Detailseite und Abspielen gehören zum Bereich, aus dem man kam.
function markTab() {
  const from = state.listHash.startsWith('#/suchen') ? 'search' : 'library';
  const current = { library: 'library', search: 'search', profile: 'profile', board: 'profile' }[state.route.name] ?? from;
  for (const link of tabLinks) {
    if (link.dataset.tab === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

// ---------- Genres und ähnliche Titel ----------

function genreCounts() {
  const counts = new Map();
  for (const t of state.titles) for (const g of t.meta?.genres ?? []) counts.set(g, (counts.get(g) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || collator.compare(a[0], b[0]));
}

const byRating = (a, b) => (b.meta?.imdbRating ?? b.meta?.tmdbRating ?? 0) - (a.meta?.imdbRating ?? a.meta?.tmdbRating ?? 0);

function similarTo(t, limit = 12) {
  const genres = new Set(t.meta?.genres ?? []);
  if (genres.size === 0) return [];
  return state.titles
    .filter((other) => other !== t)
    .map((other) => ({ other, shared: (other.meta?.genres ?? []).filter((g) => genres.has(g)).length }))
    .filter((x) => x.shared > 0)
    .sort((a, b) => b.shared - a.shared || byRating(a.other, b.other))
    .slice(0, limit)
    .map((x) => x.other);
}

function searchText(t) {
  return [t.name, t.meta?.originalTitle, t.fallbackName, ...(t.meta?.genres ?? []), ...(t.meta?.cast ?? []).map((c) => c.name)].filter(Boolean).join(' ').toLowerCase();
}

// ---------- Daten ----------

function readCache() {
  try {
    const data = JSON.parse(storageGet('localStorage', CACHE_KEY) ?? 'null');
    return data && Array.isArray(data.items) ? data : null;
  } catch {
    return null;
  }
}

function setLibrary(library) {
  state.library = library;
  configureProgress(library?.items ?? []);
  state.titles = library ? buildTitles(library) : [];
  configureTitleAliases(state.titles);
}

async function loadLibrary() {
  const source = state.source;
  const session = state.sessionId;
  const homeGeneration = homeServer.generation;
  state.loading = true;
  try {
    const [base, home] = await Promise.all([source.library(), source === oneDrive ? homeServer.library().catch(() => {
      homeServer.status = homeServer.connected ? 'Heimserver nicht erreichbar – Tailscale prüfen' : 'Bitte erneut am Heimserver anmelden'; return null;
    }) : null]);
    if (session !== state.sessionId || source !== state.source) return false;
    const result = mergeLibraries(base, homeGeneration === homeServer.generation ? home : null);
    homeServer.duplicates = result.duplicates ?? 0;
    setLibrary({ ...result, at: Date.now() });
    state.error = null;
    if (state.source === oneDrive) storageSet('localStorage', CACHE_KEY, JSON.stringify({ ...base, at: Date.now() }));
    return true;
  } catch (err) {
    if (session !== state.sessionId || source !== state.source) return false;
    if (err instanceof LibraryAccessDenied) {
      setLibrary(null);
      storageSet('localStorage', CACHE_KEY, null);
    }
    if (err instanceof SignInNeeded) {
      showSignIn('Die Anmeldung ist abgelaufen. Microsoft lässt Browser-Apps etwa einen Tag angemeldet, danach genügt ein Tippen.');
      return false;
    }
    state.error = err;
    return false;
  } finally {
    if (session === state.sessionId) state.loading = false;
  }
}

// ---------- Startseite ----------

function posterCard(t) {
  const progress = allProgress();
  const started = t.items.find((i) => !itemSeen(i) && isResumable(progress[i.id]));
  const facts = [t.year && h('li', { text: String(t.year) }), ratingItem(t.meta)].filter(Boolean);
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'poster', href: titleHash(t.key) },
      framed(art(posterOf(t), initialOf(t.name), {}, started && meter(progress[started.id]))),
      h('h3', { class: 'poster__title', text: t.name }),
      facts.length > 0 && h('ul', { class: 'facts' }, facts),
      t.items.every(itemSeen) && h('span', { class: 'seen-label', text: '✓ Gesehen' }),
    ),
    saveButton(t, true),
  );
}

// Angefangenes Video: Poster des Titels, darunter Folge oder Restzeit
function continueCard(item) {
  const t = titleOfItem(item);
  const progress = getProgress(item.id);
  const left = progress ? Math.max(0, progress.d - progress.t) : 0;
  const label = t?.kind === 'tv' ? episodeLabel(t, item) : left > 0 ? `noch ${runtimeLabel(left / 60)}` : '';
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'poster', href: watchHash(item.id) },
      framed(art(t ? posterOf(t) : item.thumb, initialOf(t?.name ?? item.title), {}, meter(progress))),
      h('h3', { class: 'poster__title', text: t?.name ?? item.title }),
      label && h('ul', { class: 'facts' }, h('li', { text: label })),
    ),
    h('details', { class: 'card-options' }, h('summary', { text: 'Optionen', 'aria-label': `Optionen für ${t?.name ?? item.title}` }),
      h('div', { class: 'card-options__body' }, seenButton(item), button('Aus Weitersehen entfernen', () => removeContinueItem(item), 'btn--small btn--quiet'))),
  );
}

function row(title, cards, { more = null } = {}) {
  const id = `row-${title.replace(/\W+/g, '-').toLowerCase()}`;
  return h(
    'section',
    { class: 'row container', 'aria-labelledby': id },
    h('div', { class: 'row__head' }, h('h2', { id, text: title }), more && h('a', { class: 'row__more', href: more, text: 'Alle' })),
    h('ul', { class: 'rail' }, cards),
  );
}

// Der Titel auf der Bühne: zuletzt angefangen, sonst der neueste mit Poster
function pickFeature() {
  const progress = allProgress();
  const resumeItem = continuedItems(state.library.items)[0];
  const resumeTitle = resumeItem && titleOfItem(resumeItem);
  if (resumeTitle?.meta?.poster) return resumeTitle;
  const withArt = state.titles.filter((t) => t.meta?.poster).sort((a, b) => b.added - a.added);
  return withArt[0] ?? [...state.titles].sort((a, b) => b.added - a.added)[0];
}

function feature(t) {
  const next = nextItemOf(t);
  const progress = getProgress(next.id);
  const facts = [ratingItem(t.meta), t.year && h('li', { text: String(t.year) }), t.meta?.fsk && h('li', {}, h('span', { class: 'badge', text: `FSK ${t.meta.fsk}` }))].filter(Boolean);
  return h(
    'section',
    { class: 'feature', 'aria-labelledby': 'feature-title' },
    h('a', { class: 'feature__link', href: titleHash(t.key), tabindex: '-1', 'aria-hidden': 'true' }, framed(art(posterOf(t), initialOf(t.name), { eager: true }), 'feature__poster')),
    h('h2', { class: 'feature__title', id: 'feature-title', text: t.name }),
    facts.length > 0 && h('ul', { class: 'facts' }, facts),
    h(
      'div',
      { class: 'actions' },
      linkButton(playLabel(t, next, progress), watchHash(next.id), 'btn--play', PLAY_ICON()),
      linkButton('Mehr Infos', titleHash(t.key), 'btn--quiet'),
      saveButton(t),
    ),
  );
}

function renderLibrary() {
  document.title = 'Heimkino';
  const lib = state.library;
  if (!lib) {
    view.replaceChildren(signHead({ heading: true }), state.error ? errorState() : skeleton());
    return;
  }
  const notices = (lib.missing ?? []).map((p) => h('p', { class: 'notice container', text: `Den Ordner „${p}“ gibt es in OneDrive noch nicht. Er entsteht, sobald dort die erste Handy-Fassung liegt.` }));
  if (state.error) notices.unshift(h('p', { class: 'notice container', role: 'status', text: 'Gerade keine Verbindung zu OneDrive. Du siehst den letzten Stand.' }));

  if (state.titles.length === 0) {
    view.replaceChildren(signHead({ heading: true }), ...notices, stateBlock({ title: 'Noch keine Filme', text: 'In OneDrive liegen noch keine Handy-Fassungen. Sie erscheinen hier, sobald die Umwandlung auf dem Laptop die ersten fertig hat.', actions: [button('Neu laden', refresh)] }));
    return;
  }

  const progress = allProgress();
  const watched = watchedItems(state.library.items);
  const resumable = continuedItems(state.library.items).slice(0, 12);
  const saved = savedKeys().map(titleByKey).filter(Boolean);
  const lastSeen = watched[0] && titleOfItem(watched[0]);
  const because = lastSeen ? similarTo(lastSeen) : [];
  const recent = [...state.titles].sort((a, b) => b.added - a.added).slice(0, 12);
  const series = state.titles.filter((t) => t.kind === 'tv');
  const movies = state.titles.filter((t) => t.kind !== 'tv');
  // Genre-Reihen erst ab drei Titeln, höchstens drei Reihen
  const genreRows = genreCounts()
    .filter(([, n]) => n >= 3)
    .slice(0, 3)
    .map(([g]) => row(g, state.titles.filter((t) => t.meta?.genres?.includes(g)).sort(byRating).slice(0, 12).map(posterCard), { more: searchHash({ genre: g }) }));

  const parts = [
    signHead({ heading: true }),
    h('nav', { class: 'container library-tools', 'aria-label': 'Deine Listen' }, linkButton('Meine Liste', '#/meine-liste', 'btn--small btn--quiet'), linkButton('Alle unter Weitersehen', '#/weitersehen', 'btn--small btn--quiet')),
    listNotice(),
    feature(pickFeature()),
    ...notices,
    resumable.length > 0 && row('Weitersehen', resumable.map(continueCard), { more: '#/weitersehen' }),
    saved.length > 0 && row('Meine Liste', saved.slice(0, 12).map(posterCard), { more: '#/meine-liste' }),
    because.length > 0 && row(`Weil du „${lastSeen.name}“ geschaut hast`, because.map(posterCard)),
    state.titles.length > 6 && row('Neu hinzugefügt', recent.map(posterCard)),
    series.length > 0 && row('Serien', series.map(posterCard)),
    ...genreRows,
    movies.length > 0 && h(
      'section',
      { class: 'row container', 'aria-labelledby': 'row-all' },
      h('div', { class: 'row__head' }, h('h2', { id: 'row-all', text: 'Alle Filme' }), h('span', { class: 'count', text: `${movies.length}` })),
      h('ul', { class: 'grid' }, movies.map(posterCard)),
    ),
  ];
  view.replaceChildren(...parts.filter(Boolean));
}

async function renderCollection(kind, token) {
  if (!(await ensureLibrary(token))) return;
  const saved = kind === 'watchlist';
  const name = saved ? 'Meine Liste' : 'Weitersehen';
  const items = saved ? savedKeys().map(titleByKey).filter(Boolean) : continuedItems(state.library.items);
  document.title = `${name} | Heimkino`;
  view.replaceChildren(h('section', { class: 'page container collection' },
    linkButton('Zur Startseite', '#/', 'btn--small btn--quiet'),
    h('h1', { class: 'page-title', id: 'collection-heading', tabindex: '-1', text: name }),
    h('p', { class: 'notice', text: saved ? 'Für später gemerkt. Deine Liste bleibt auf diesem Gerät gespeichert.' : `${items.length} angefangene ${items.length === 1 ? 'Wiedergabe' : 'Wiedergaben'}. Unter Optionen kannst du aufräumen; deine Sehposition bleibt erhalten.` }),
    listNotice(),
    items.length ? h('ul', { class: 'grid collection__grid' }, items.map(saved ? posterCard : continueCard)) :
      h('div', { class: 'state' }, h('h2', { text: saved ? 'Noch nichts gemerkt' : 'Alles aufgeräumt' }),
        h('p', { text: saved ? 'Tippe bei einem Film oder einer Serie auf „+ Merken“ oder „+ Meine Liste“.' : 'Hier erscheinen deine angefangenen Filme und Folgen.' }),
        linkButton('Filme entdecken', '#/')),
  ));
}

// ---------- Suchen ----------

function genreTiles() {
  return h(
    'ul',
    { class: 'tiles' },
    genreCounts().map(([g, n]) => {
      const pick = state.titles.filter((t) => t.meta?.genres?.includes(g) && t.meta?.backdrop).sort(byRating)[0];
      return h(
        'li',
        {},
        h(
          'a',
          { class: 'tile', href: searchHash({ genre: g }) },
          framed([art(pick ? backdropOf(pick) : null, ''), h('span', { class: 'tile__label' }, h('span', { class: 'tile__name', text: g }), h('span', { class: 'tile__count', text: `${n} Titel` }))]),
        ),
      );
    }),
  );
}

function fillResults(results) {
  const { q = '', genre = '' } = state.route;
  const needle = q.trim().toLowerCase();
  if (!needle && !genre) {
    results.replaceChildren(genreCounts().length > 0 ? genreTiles() : h('ul', { class: 'grid' }, state.titles.map(posterCard)));
    return;
  }
  let found = state.titles;
  if (genre) found = found.filter((t) => t.meta?.genres?.includes(genre));
  if (needle) found = found.filter((t) => searchText(t).includes(needle));
  if (found.length === 0) {
    results.replaceChildren(h('div', { class: 'state' }, h('h2', { text: 'Nichts gefunden' }), h('p', { text: needle ? `Zu „${q.trim()}“${genre ? ` im Genre ${genre}` : ''} gibt es keinen Titel. Prüfe die Schreibweise.` : `Im Genre ${genre} gibt es noch keinen Titel.` })));
    return;
  }
  const what = [genre, needle && `„${q.trim()}“`].filter(Boolean).join(', ');
  results.replaceChildren(h('h2', { class: 'search__count', text: `${found.length} Treffer: ${what}` }), h('ul', { class: 'grid' }, found.sort(byRating).map(posterCard)));
}

function renderSearch() {
  document.title = 'Suchen | Heimkino';
  if (!state.library) {
    view.replaceChildren(state.error ? errorState() : skeleton());
    return;
  }
  const { q = '', genre = '' } = state.route;
  const results = h('div', { class: 'search__results' });
  const input = h('input', { class: 'input', id: 'search', name: 'q', type: 'search', placeholder: 'Titel, Genre oder Name', autocomplete: 'off', enterkeyhint: 'search', value: q });
  let timer = null;
  input.addEventListener('input', () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      state.route = { ...state.route, q: input.value };
      state.listHash = searchHash(state.route);
      window.history.replaceState(null, '', state.listHash);
      fillResults(results);
    }, 120);
  });
  const pickGenre = (g) => {
    state.route = { ...state.route, q: input.value, genre: g };
    state.listHash = searchHash(state.route);
    window.history.replaceState(null, '', state.listHash);
    renderSearch();
  };
  const genres = genreCounts();
  view.replaceChildren(
    h(
      'div',
      { class: 'page container search' },
      h('h1', { class: 'page-title', text: 'Suchen' }),
      h('form', { class: 'searchbox', role: 'search', onsubmit: (event) => { event.preventDefault(); input.blur(); } }, h('label', { class: 'visually-hidden', for: 'search', text: 'Titel suchen' }), SEARCH_ICON(), input),
      genres.length > 0 && h(
        'ul',
        { class: 'tickets', 'aria-label': 'Genres' },
        genres.map(([g]) => h('li', {}, h('button', { class: 'ticket', type: 'button', 'aria-pressed': String(genre === g), text: g, onclick: () => pickGenre(genre === g ? '' : g) }))),
      ),
      results,
    ),
  );
  fillResults(results);
}

// ---------- Profil ----------

function versionFooter() {
  const native = window.heimkinoAppUpdates;
  const messages = { idle: 'Updates werden beim Öffnen automatisch geprüft.', checking: 'Suche nach App-Updates …', current: 'Die App ist aktuell.', downloading: 'Neue App-Version wird heruntergeladen …', ready: `Version ${native?.latestVersion ?? ''} ist bereit. Android fragt vor der Installation nach deiner Bestätigung.`, error: 'Updateprüfung gerade nicht möglich. Bitte später erneut versuchen.' };
  const status = h('p', { role: 'status', 'aria-live': 'polite', text: messages[native?.status] ?? messages.idle });
  const check = button(native && ['checking', 'downloading'].includes(native.status) ? 'Suche läuft …' : 'Nach Updates suchen', () => {
    check.disabled = true; check.textContent = 'Suche läuft …'; status.textContent = 'Suche nach App-Updates …';
    try { native.check(); } catch { status.textContent = 'Die Updateprüfung konnte nicht gestartet werden. Bitte Heimkino neu öffnen.'; check.disabled = false; check.textContent = 'Nach Updates suchen'; }
  }, 'btn--quiet');
  check.disabled = Boolean(native && ['checking', 'downloading'].includes(native.status));
  return h('footer', { class: 'profile__version' },
    native?.version && h('p', { text: `App-Version ${native.version}` }),
    h('p', { text: `Web-Version ${WEB_VERSION.startsWith('__') ? 'Entwicklung' : WEB_VERSION}` }),
    native && status,
    native?.lastCheckedAt > 0 && h('p', { class: 'help', text: `Zuletzt geprüft: ${new Date(native.lastCheckedAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'medium' })}` }),
    native && h('div', { class: 'actions' },
      native.status === 'ready' && button('Update installieren', () => native.install()),
      check));
}

function renderProfile() {
  state.teardown?.(); state.teardown = null;
  document.title = 'Profil | Heimkino';
  const lib = state.library;
  const isDemo = state.source === demo;
  const when = lib?.at ? new Date(lib.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '';
  const hasMeta = Object.keys(lib?.meta ?? {}).length > 0;
  const refreshButton = button(state.loading ? 'Lädt ...' : 'Bibliothek aktualisieren', refresh);
  if (state.loading) refreshButton.setAttribute('aria-busy', 'true');
  const signOut = () => {
    invalidateSession();
    logout();
    storageSet('localStorage', CACHE_KEY, null);
    window.location.replace(window.location.pathname);
  };
  const homeSection = isDemo ? null : mountHomeServer({ onChange: async () => { await loadLibrary(); if (state.route.name === 'profile') renderProfile(); } });
  if (homeSection) state.teardown = () => homeSection.dispose?.();
  view.replaceChildren(
    h(
      'div',
      { class: 'page container profile' },
      h('h1', { class: 'page-title', text: 'Profil' }),
      h('div', { class: 'actions' }, linkButton('Meine Liste', '#/meine-liste', 'btn--quiet'), linkButton('Alle unter Weitersehen', '#/weitersehen', 'btn--quiet'), linkButton('Filmwünsche', '#/filmwuensche', 'btn--quiet')),
      framed(
        h('dl', { class: 'filedata' }, [
          ['Konto', isDemo ? 'Demo' : state.account || 'Microsoft-Konto'],
          ['Titel', lib ? String(state.titles.length) : ''],
          ['Stand', when],
        ].filter(([, v]) => v).map(([label, value]) => h('div', {}, h('dt', { text: label }), h('dd', { text: value })))),
        'profile__card',
      ),
      h('div', { class: 'actions' }, refreshButton, !isDemo && button('Konto wechseln', switchAccount, 'btn--quiet'), isDemo ? button('Demo beenden', endDemo, 'btn--quiet') : button('Abmelden', signOut, 'btn--quiet')),
      homeSection,
      hasMeta && h('p', { class: 'credit', text: 'Diese App nutzt die TMDB-API, ist aber nicht von TMDB unterstützt oder zertifiziert.' }),
      versionFooter(),
    ),
  );
}

function skeleton() {
  return h('div', { class: 'page', 'aria-hidden': 'true' }, h('div', { class: 'container' }, h('ul', { class: 'grid' }, Array.from({ length: 9 }, () => h('li', { class: 'skeleton' }, h('div', { class: 'skeleton__frame', style: { 'aspect-ratio': '2 / 3' } }), h('div', { class: 'skeleton__line' }))))));
}

function errorState() {
  if (state.error instanceof LibraryAccessDenied) {
    return stateBlock({
      title: 'Kein Zugriff auf die Bibliothek',
      text: state.error.message,
      actions: [button('Anderes Microsoft-Konto', switchAccount), button('Erneut prüfen', refresh, 'btn--quiet')],
    });
  }
  const offline = navigator.onLine === false;
  return stateBlock({
    title: offline ? 'Kein Internet' : 'OneDrive antwortet nicht',
    text: offline ? 'Ohne Verbindung lässt sich die Bibliothek nicht laden. Versuch es, sobald du wieder Netz hast.' : `${state.error?.message ?? 'Unbekannter Fehler.'} Versuch es gleich noch einmal.`,
    actions: [button('Erneut versuchen', refresh)],
  });
}

// ---------- Detailseite ----------

async function ensureLibrary(token) {
  if (state.library) return true;
  view.replaceChildren(skeleton());
  await loadLibrary();
  if (token === state.renderId && !state.library && state.error && !document.body.hasAttribute('data-locked')) {
    view.replaceChildren(errorState());
  }
  return token === state.renderId && Boolean(state.library);
}

async function renderTitle(key, token) {
  if (!(await ensureLibrary(token))) return;
  const t = titleByKey(key);
  if (!t) {
    view.replaceChildren(stateBlock({ title: 'Diesen Titel gibt es nicht mehr', text: 'Er wurde in OneDrive verschoben oder gelöscht.', actions: [linkButton('Zur Startseite', '#/')] }));
    return;
  }
  document.title = `${t.name} | Heimkino`;
  const meta = t.meta ?? {};
  const next = nextItemOf(t);
  const progress = getProgress(next.id);
  const resumable = !itemSeen(next) && isResumable(progress);

  const facts = [
    ratingItem(meta, { long: true }),
    t.year && h('li', { text: String(t.year) }),
    meta.fsk && h('li', {}, h('span', { class: 'badge', text: `FSK ${meta.fsk}` })),
    t.kind === 'movie' && (meta.runtime || next.duration) > 0 && h('li', { text: runtimeLabel(meta.runtime || next.duration / 60) }),
    t.kind === 'tv' && h('li', { text: `${t.items.length} ${t.items.length === 1 ? 'Folge' : 'Folgen'}` }),
    meta.genres?.length > 0 && h('li', { text: meta.genres.slice(0, 3).join(', ') }),
  ].filter(Boolean);

  const actions = [linkButton(playLabel(t, next, progress), watchHash(next.id), 'btn--play', PLAY_ICON())];
  actions.push(saveButton(t));
  if (t.kind !== 'tv') actions.push(seenButton(next));
  if (isHidden(next)) actions.push(button('Wieder unter Weitersehen anzeigen', () => { restoreContinue(next); render(); announce('Wieder unter Weitersehen sichtbar.'); }, 'btn--quiet'));
  if (resumable) actions.push(button('Von Anfang', () => { clearProgress(next.id); window.location.hash = watchHash(next.id); }, 'btn--quiet'));
  // Zweite Fassung: HD, wenn es eine gibt, oder zurück zur normalen, wenn gerade die HD-Fassung läuft
  if (next.isHd) actions.push(linkButton('In 720p abspielen', watchHash(next.base.id), 'btn--quiet'));
  else if (next.hd) actions.push(linkButton('In HD abspielen', watchHash(next.hd.id), 'btn--quiet'));
  if (meta.trailer) actions.push(button('Trailer', () => openTrailer(t), 'btn--quiet'));

  const sections = [];
  if (t.kind === 'tv') {
    const all = allProgress();
    sections.push(
      h(
        'section',
        { class: 'detail__section container', 'aria-labelledby': 'episodes' },
        h('h2', { id: 'episodes', text: 'Folgen' }),
        h(
          'ol',
          { class: 'episodes' },
          t.items.map((item) => {
            const em = episodeMeta(t, item);
            const image = em?.still ?? item.thumb;
            const minutes = em?.runtime || (item.duration ? Math.round(item.duration / 60) : null);
            return h(
              'li',
              {},
              h(
                'a',
                { class: 'episode', href: watchHash(item.id) },
                framed(art(image, String(item.episode ?? ''), {}, meter(all[item.id]))),
                h('div', { class: 'episode__body' }, h('h3', { class: 'episode__title', text: episodeLabel(t, item) }), minutes > 0 && h('ul', { class: 'facts' }, h('li', { text: runtimeLabel(minutes) })), em?.overview && h('p', { class: 'episode__text', text: em.overview })),
              ),
              h('div', { class: 'episode__actions' }, itemSeen(item) && h('span', { class: 'seen-label', text: '✓ Gesehen' }), seenButton(item), isHidden(item) && button('Wieder unter Weitersehen anzeigen', () => { restoreContinue(item); render(); }, 'btn--small btn--quiet')),
            );
          }),
        ),
      ),
    );
  }
  if (meta.cast?.length > 0) {
    sections.push(
      h(
        'section',
        { class: 'detail__section container', 'aria-labelledby': 'cast' },
        h('h2', { id: 'cast', text: 'Besetzung' }),
        h(
          'ul',
          { class: 'rail rail--cast' },
          meta.cast.map((c) => h('li', { class: 'person' }, h('div', { class: 'person__ring' }, art(c.photo, initialOf(c.name), { className: 'art person__photo' })), h('p', { class: 'person__name', text: c.name }), c.role && h('p', { class: 'person__role', text: c.role }))),
        ),
      ),
    );
  }
  const similar = similarTo(t);
  if (similar.length > 0) {
    sections.push(
      h(
        'section',
        { class: 'detail__section container', 'aria-labelledby': 'similar' },
        h('h2', { id: 'similar', text: similar.every((s) => s.kind === 'movie') ? 'Ähnliche Filme' : 'Ähnliche Titel' }),
        h('ul', { class: 'rail' }, similar.map(posterCard)),
      ),
    );
  }
  const file = t.items[0];
  sections.push(
    h(
      'section',
      { class: 'detail__section container', 'aria-labelledby': 'filedata' },
      h('h2', { id: 'filedata', text: 'Datei' }),
      h('dl', { class: 'filedata' }, [
        ['Auflösung', resolutionLabel(file.width, file.height)],
        ['Größe', formatBytes(t.items.reduce((sum, i) => sum + (i.size ?? 0), 0))],
        ['Format', 'MP4, H.264 und AAC'],
        ['HD-Fassung', file.hd ? [resolutionLabel(file.hd.width, file.hd.height), formatBytes(file.hd.size)].filter(Boolean).join(', ') : ''],
      ].filter(([, v]) => v).map(([label, value]) => h('div', {}, h('dt', { text: label }), h('dd', { text: value })))),
    ),
  );

  view.replaceChildren(
    h(
      'article',
      { class: 'detail' },
      h('div', { class: 'container detail__top' }, h('a', { class: 'btn btn--small btn--quiet back', href: state.listHash, text: state.listHash === '#/meine-liste' ? 'Zu Meine Liste' : state.listHash === '#/weitersehen' ? 'Zu Weitersehen' : state.listHash.startsWith('#/suchen') ? 'Zur Suche' : 'Zur Startseite' })),
      listNotice(),
      h(
        'header',
        { class: 'container detail__head' },
        h('div', { class: 'marquee' }, h('h1', { class: 'marquee__title', text: t.name })),
        meta.originalTitle && meta.originalTitle !== t.name && h('p', { class: 'detail__original', text: `Originaltitel: ${meta.originalTitle}` }),
      ),
      h(
        'div',
        { class: 'container detail__layout' },
        framed(art(meta.poster ?? posterOf(t), initialOf(t.name), { alt: `Poster: ${t.name}`, eager: true }), 'detail__poster'),
        h(
          'div',
          { class: 'detail__info' },
          facts.length > 0 && h('ul', { class: 'facts' }, facts),
          h('div', { class: 'actions' }, actions),
          meta.tagline && h('p', { class: 'detail__tagline', text: meta.tagline }),
          meta.overview && h('p', { class: 'detail__overview', text: meta.overview }),
          !t.meta && h('p', { class: 'hint', text: 'Poster und Beschreibung für diesen Titel kommen in Kürze von selbst dazu.' }),
        ),
      ),
      ...sections,
    ),
  );
}

async function switchAccount(event) {
  if (event?.currentTarget) event.currentTarget.disabled = true;
  invalidateSession();
  logout();
  setLibrary(null);
  state.account = '';
  storageSet('localStorage', CACHE_KEY, null);
  try {
    await login();
  } catch (err) {
    showSignIn(err.message, { auto: false });
  }
}

// Trailer von YouTube, erst beim Klick geladen (ohne Cookies: youtube-nocookie.com)
function openTrailer(t) {
  const frame = h('div', { class: 'frame trailer__frame' });
  const dialog = h(
    'dialog',
    { class: 'trailer', 'aria-label': `Trailer: ${t.name}` },
    h('div', { class: 'trailer__bar' }, h('h2', { text: `Trailer: ${t.name}` }), button('Schließen', () => dialog.close(), 'btn--quiet')),
    frame,
  );
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  const iframe = h('iframe', {
    src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(t.meta.trailer)}?autoplay=1&rel=0&hl=de`,
    title: `Trailer: ${t.name}`,
    allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
    allowfullscreen: true,
    referrerpolicy: 'strict-origin-when-cross-origin',
  });
  frame.append(iframe);
  document.body.append(dialog);
  dialog.showModal();
}

// ---------- Abspielen ----------

async function renderWatch(id, token) {
  if (!(await ensureLibrary(token))) return;
  const item = withHd(state.library.items).find((i) => i.id === id);
  if (!item) {
    view.replaceChildren(stateBlock({ title: 'Dieses Video gibt es nicht mehr', text: 'Es wurde in OneDrive verschoben oder gelöscht.', actions: [linkButton('Zur Startseite', '#/')] }));
    return;
  }
  const t = titleOfItem(item);
  const name = t?.name ?? item.title;
  rememberQuality(item.id);
  document.title = `${name} | Heimkino`;
  const ctx = { item, t, video: null, media: h('div', { class: 'player__media' }), notice: h('p', { class: 'notice', 'aria-live': 'polite' }), resumed: false, retried: false, lastSave: 0, token };
  const following = nextInList(t, item.base ?? item);
  // Umschalten zwischen HD und 720p: die andere Fassung startet an derselben Stelle
  const other = item.isHd ? item.base : hdVersion(item);
  const switchTo = () => {
    const v = ctx.video;
    if (v && v.currentTime > 0 && Number.isFinite(v.duration)) saveProgress(other.id, v.currentTime, v.duration);
    window.location.hash = watchHash(other.id);
  };
  const sub = t?.kind === 'tv' ? episodeLabel(t, item) : '';
  // Umschalter mit beiden Möglichkeiten: die aktive ist golden, die andere wechselt
  const quality = other && h(
    'div',
    { class: 'quality', role: 'group', 'aria-label': 'Bildqualität' },
    h('button', { class: 'quality__opt', type: 'button', 'aria-pressed': String(!item.isHd), onclick: item.isHd ? switchTo : null, text: '720p' }),
    h('button', { class: 'quality__opt', type: 'button', 'aria-pressed': String(Boolean(item.isHd)), onclick: item.isHd ? null : switchTo, text: 'HD' }),
  );

  view.replaceChildren(
    h(
      'div',
      { class: 'page page--watch' },
      h(
        'div',
        { class: 'container player' },
        h(
          'div',
          { class: 'player__bar' },
          h('a', { class: 'btn btn--small btn--quiet back', href: t ? titleHash(t.key) : '#/', text: 'Zurück' }),
          h(
            'div',
            { class: 'actions' },
            quality,
            following && linkButton('Nächste Folge', watchHash(following.id), 'btn--small'),
          ),
        ),
        framed(ctx.media, 'player__screen'),
        h('div', { class: 'player__caption' }, h('h1', { class: 'player__title', text: name }), sub && h('p', { class: 'player__sub', text: sub })),
        ctx.notice,
      ),
      popcornBucket(),
    ),
  );
  ctx.onKey = (event) => onKey(ctx, event);
  document.addEventListener('keydown', ctx.onKey, true);
  state.savePlayback = () => persist(ctx);
  state.teardown = () => {
    document.removeEventListener('keydown', ctx.onKey, true);
    disposePlayer(ctx);
    state.savePlayback = null;
  };
  await mountVideo(ctx, { resumeAt: itemSeen(item) ? 0 : null, autoplay: true });
}

async function mountVideo(ctx, { resumeAt = null, autoplay = false } = {}) {
  const { item, t } = ctx;
  ctx.pendingStart?.abort();
  const startId = ctx.startId = (ctx.startId ?? 0) + 1;
  const controller = new AbortController();
  ctx.pendingStart = controller;
  const current = () => ctx.token === state.renderId && ctx.startId === startId && !controller.signal.aborted;
  ctx.shouldPlay = autoplay;
  ctx.resumeAt = resumeAt;
  ctx.media.replaceChildren(panel({ title: item.home && !ctx.forceOneDrive ? 'Film wird vorbereitet …' : 'Video wird geladen …',
    text: item.home && !ctx.forceOneDrive ? 'Der Heimserver bereitet die Wiedergabe vor. Das kann etwa eine Minute dauern. Heimkino wartet bis zu zwei Minuten. Mit Zurück kannst du abbrechen.' : 'Die Abspieladresse wird geladen.' }));
  let url;
  try {
    ctx.homeActive = false;
    if (item.home && !ctx.forceOneDrive && homeServer.connected) {
      try { url = await homeServer.playUrl(item.home.id, { signal: controller.signal }); if (!current()) return; ctx.homeActive = true; }
      catch (error) { if (!current() || item.homeOnly) throw error; ctx.forceOneDrive = true; }
    }
    if (!url) {
      if (item.homeOnly) throw new Error('Heimserver nicht verbunden. Tailscale einschalten und im Profil am Heimserver anmelden.');
      url = await state.source.playUrl(item);
    }
  } catch (err) {
    if (!current()) return;
    if (err instanceof SignInNeeded) {
      showSignIn('Die Anmeldung ist abgelaufen. Danach geht es mit diesem Video weiter.');
      return;
    }
    ctx.media.replaceChildren(panel({ title: 'Das Video lässt sich nicht laden', text: err.message, tone: 'error', actions: [button('Erneut versuchen', () => mountVideo(ctx, { resumeAt, autoplay }))] }));
    return;
  } finally {
    if (ctx.pendingStart === controller) ctx.pendingStart = null;
  }
  if (!current()) return;

  const poster = (t && episodeMeta(t, item)?.still) ?? (t ? backdropOf(t) : item.thumb);
  const video = h('video', { controls: true, playsinline: true, preload: 'metadata', poster: poster ?? null, 'aria-label': t?.name ?? item.title });
  ctx.video = video;
  ctx.media.replaceChildren(h('div', { class: 'stage' }, video));

  video.addEventListener('loadedmetadata', () => {
    if (resumeAt !== null) {
      video.currentTime = resumeAt;
      return;
    }
    const saved = getProgress(item.id);
    if (!ctx.resumed && isResumable(saved) && saved.t < video.duration - 15) {
      ctx.resumed = true;
      video.currentTime = saved.t;
      ctx.notice.replaceChildren(button('Von Anfang', () => { video.currentTime = 0; clearProgress(item.id); ctx.notice.replaceChildren(); }, 'btn--small btn--quiet'));
    }
  });
  video.addEventListener('timeupdate', () => {
    const now = Date.now();
    if (now - ctx.lastSave > 5000) {
      ctx.lastSave = now;
      persist(ctx);
    }
  });
  video.addEventListener('play', () => { ctx.shouldPlay = true; });
  video.addEventListener('playing', () => {
    restoreContinue(item);
    setSeen(item, null);
  });
  video.addEventListener('pause', () => {
    if (!video.error) ctx.shouldPlay = false;
    persist(ctx);
  });
  video.addEventListener('ended', () => {
    ctx.shouldPlay = false;
    saveProgress(item.id, video.duration, video.duration);
    showNext(ctx);
  });
  video.addEventListener('error', () => onVideoError(ctx));
  video.src = url;
  if (autoplay) video.play().catch(() => {}); // verweigert der Browser den Start, genügt ein Tippen auf Wiedergabe
}

function persist(ctx) {
  const v = ctx.video;
  if (v && Number.isFinite(v.duration) && v.currentTime > 0) saveProgress(ctx.item.id, v.currentTime, v.duration);
}

function disposePlayer(ctx) {
  ctx.pendingStart?.abort();
  ctx.pendingStart = null;
  ctx.startId = (ctx.startId ?? 0) + 1;
  persist(ctx);
  if (!ctx.video) return;
  ctx.video.pause();
  ctx.video.removeAttribute('src');
  ctx.video.load();
  ctx.video = null;
}

// Die Abspieladresse von OneDrive gilt nur etwa eine Stunde. Läuft sie während einer langen Pause ab,
// wird einmal eine neue geholt und an derselben Stelle weitergemacht.
function onVideoError(ctx) {
  if (ctx.token !== state.renderId) return;
  const error = ctx.video?.error;
  if (!error || error.code === 1) return;
  const position = ctx.video.currentTime > 0 ? ctx.video.currentTime : (ctx.resumeAt ?? getProgress(ctx.item.id)?.t ?? 0);
  if (!ctx.retried) {
    ctx.retried = true;
    if (ctx.homeActive && !ctx.item.homeOnly) ctx.forceOneDrive = true;
    mountVideo(ctx, { resumeAt: position, autoplay: Boolean(ctx.shouldPlay) });
    return;
  }
  ctx.video = null;
  ctx.media.replaceChildren(
    panel({
      title: 'Das Video lässt sich nicht abspielen',
      text: ctx.homeActive || ctx.item.homeOnly
        ? `Der Heimserver-Stream ${error.code === 3 ? 'konnte nicht decodiert werden' : error.code === 4 ? 'wurde vom Player abgelehnt' : 'konnte nicht geladen werden'} (V${error.code}). Bitte diese Meldung zur Fehlerprüfung angeben.`
        : error.code === 4 ? 'Dieses Format kennt der Browser nicht. Die Handy-Fassungen sind MP4 mit H.264, die laufen überall.' : 'Die Verbindung ist abgebrochen. Prüfe das Netz und versuch es noch einmal.',
      tone: 'error',
      actions: [button('Noch einmal versuchen', () => { ctx.retried = false; mountVideo(ctx, { resumeAt: position, autoplay: true }); })],
    }),
  );
}

// ---------- Popcorn ----------
// Die Tüte steht unten vor einem. Nach oben wischen: Sie ruckt kurz, und Popcorn fliegt im Bogen nach vorne
// auf die Leinwand (wird dabei kleiner, weil es sich entfernt), prallt ab und rutscht daran herunter.
// Ein paar Körner fallen zu kurz. Je schneller gewischt, desto mehr und desto schneller.

const SVG_NS = 'http://www.w3.org/2000/svg';
const KERNEL_FILLS = [
  ['#fffef8', '#fbf1d6', '#ebd09a', '#b98b4a'],
  ['#fffbea', '#f8e3a8', '#e3b862', '#a8752e'],
  ['#fff6d2', '#f3d27a', '#d9a13f', '#93601f'],
];
let kernelShapes = null;
let flying = 0;

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

// Einmal: Farbverläufe für die Körner und acht verschiedene Kornformen aus mehreren Bäuschen
function makeKernelShapes() {
  const defs = svgEl('svg', { width: 0, height: 0, 'aria-hidden': 'true', style: 'position:absolute' });
  const d = svgEl('defs', {});
  KERNEL_FILLS.forEach((stops, i) => {
    const g = svgEl('radialGradient', { id: `kernel-${i}`, cx: 0.36, cy: 0.32, r: 0.75 });
    [0, 0.45, 0.8, 1].forEach((offset, j) => g.append(svgEl('stop', { offset, 'stop-color': stops[j] })));
    d.append(g);
  });
  defs.append(d);
  document.body.append(defs);
  return Array.from({ length: 8 }, () => {
    const svg = svgEl('svg', { viewBox: '-20 -20 40 40', 'aria-hidden': 'true' });
    const fill = `url(#kernel-${Math.floor(Math.random() * KERNEL_FILLS.length)})`;
    const n = 4 + Math.floor(Math.random() * 3);
    const base = Math.random() * Math.PI * 2;
    const puffs = Array.from({ length: n }, (_, i) => {
      const a = base + (i * Math.PI * 2) / n + (Math.random() - 0.5) * 0.9;
      const dist = 5 + Math.random() * 4;
      return [Math.cos(a) * dist, Math.sin(a) * dist * 0.85, 7.5 + Math.random() * 3.5];
    }).sort((p, q) => p[1] - q[1]);
    for (const [x, y, r] of puffs) svg.append(svgEl('circle', { cx: x.toFixed(1), cy: y.toFixed(1), r: r.toFixed(1), fill }));
    svg.append(svgEl('circle', { cx: -1, cy: -1.5, r: 8, fill }));
    if (Math.random() < 0.5) svg.append(svgEl('ellipse', { cx: (Math.random() - 0.5) * 8, cy: 3 + Math.random() * 3, rx: 2.4, ry: 1.4, fill: '#9a5b1d' }));
    return svg;
  });
}

function throwPopcorn(img, power) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || flying > 90) return;
  kernelShapes ??= makeKernelShapes();
  const box = img.getBoundingClientRect();
  const layer = document.querySelector('.popcorn-burst') ?? document.body.appendChild(h('div', { class: 'popcorn-burst', 'aria-hidden': 'true' }));
  const centerX = box.left + box.width / 2;
  const count = Math.round(10 + power * 9);
  const rand = (a, b) => a + (b - a) * Math.random();

  img.animate(
    [{ transform: 'none' }, { transform: 'translateY(-14px) rotate(-2.5deg) scale(1.02)', offset: 0.18 }, { transform: 'translateY(3px) rotate(0.8deg)', offset: 0.5 }, { transform: 'none' }],
    { duration: 520, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
  );
  navigator.vibrate?.(12);

  // Ziel ist die Leinwand: das Bild im Goldrahmen
  const screen = document.querySelector('.player__screen')?.getBoundingClientRect() ?? { left: box.left, top: 40, width: box.width, height: box.width * 0.56 };
  const at = (x, y, rot, sx, sy = sx) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) rotate(${rot.toFixed(0)}deg) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;

  for (let i = 0; i < count; i += 1) {
    // Start: irgendwo auf dem Popcorn-Berg in der Öffnung der Tüte (im Foto bei 20 bis 36 % der Höhe)
    const x0 = box.left + box.width * rand(0.14, 0.86);
    const y0 = box.top + box.height * rand(0.2, 0.36);
    // Ziel: eine Stelle auf der Leinwand; etwa jedes siebte Korn fällt zu kurz und landet davor
    const short = Math.random() < 0.15;
    const tx = screen.left + screen.width * rand(0.1, 0.9) + (centerX - x0) * -0.15;
    const ty = short ? screen.top + screen.height + rand(15, 80) : screen.top + screen.height * rand(0.1, 0.85);
    const fly = rand(0.55, 0.85) / Math.sqrt(power); // Sekunden bis zum Aufprall
    const squash = 0.06;
    const slide = rand(0.45, 0.75); // Herunterrutschen und Verblassen
    const total = fly + squash + slide;
    const arc = rand(40, 140) * power; // Bogen über die gerade Linie hinaus
    const s0 = rand(1.0, 1.3);
    const s1 = short ? rand(0.5, 0.65) : rand(0.3, 0.45); // weiter weg, also kleiner
    const spin = rand(-540, 540);
    const drop = rand(40, 130);
    const drift = rand(-14, 14);
    const frames = [];
    for (let k = 0; k <= 14; k += 1) {
      const p = k / 14;
      const x = x0 + (tx - x0) * p;
      const y = y0 + (ty - y0) * p - arc * 4 * p * (1 - p);
      const scale = s0 * (s1 / s0) ** (p ** 0.7);
      frames.push({ transform: at(x, y, spin * p, scale), opacity: 1, offset: (p * fly) / total });
    }
    // Aufprall: kurz platt gedrückt
    frames.push({ transform: at(tx, ty, spin, s1 * 1.18, s1 * 0.78), opacity: 1, offset: (fly + squash) / total });
    // an der Leinwand herunterrutschen und verblassen
    for (let k = 1; k <= 8; k += 1) {
      const q = k / 8;
      frames.push({ transform: at(tx + drift * q, ty + drop * q * q, spin + 70 * q, s1 * (1 - 0.12 * q)), opacity: 1 - q ** 1.4, offset: Math.min(1, (fly + squash + q * slide) / total) });
    }
    const T = total;
    const kernel = h('div', { class: 'kernel' }, kernelShapes[Math.floor(Math.random() * kernelShapes.length)].cloneNode(true));
    layer.append(kernel);
    flying += 1;
    const anim = kernel.animate(frames, { duration: T * 1000, delay: rand(0, 140) * (i / count), easing: 'linear', fill: 'backwards' });
    anim.finished.catch(() => {}).finally(() => {
      kernel.remove();
      flying -= 1;
    });
  }
}

function popcornBucket() {
  const img = h('img', { src: './popcorn.jpg', alt: '', decoding: 'async', draggable: 'false' });
  const bucket = h('div', { class: 'popcorn', 'aria-hidden': 'true' }, img);
  let start = null;
  bucket.addEventListener('pointerdown', (event) => {
    start = { y: event.clientY, t: performance.now(), id: event.pointerId, fired: false };
    bucket.setPointerCapture?.(event.pointerId);
  });
  bucket.addEventListener('pointermove', (event) => {
    if (!start || start.fired || event.pointerId !== start.id) return;
    const dy = start.y - event.clientY;
    if (dy < 40) return;
    start.fired = true; // schon beim Wischen werfen, nicht erst beim Loslassen
    const speed = dy / Math.max(16, performance.now() - start.t); // Pixel pro Millisekunde
    throwPopcorn(img, Math.min(1.45, Math.max(0.7, speed * 0.8)));
  });
  const end = () => {
    start = null;
  };
  bucket.addEventListener('pointerup', end);
  bucket.addEventListener('pointercancel', end);
  return bucket;
}

// Die nächste Folge einer Serie (bei Filmen gibt es keine)
function nextInList(t, item) {
  if (t?.kind !== 'tv') return null;
  const at = t.items.findIndex((i) => i.id === item.id);
  return at >= 0 ? (t.items[at + 1] ?? null) : null;
}

function showNext(ctx) {
  const next = nextInList(ctx.t, ctx.item.base ?? ctx.item);
  if (!next) return;
  ctx.notice.replaceChildren(`Als Nächstes: ${episodeLabel(ctx.t, next)} `, button('Abspielen', () => { window.location.hash = watchHash(next.id); }));
}

function onKey(ctx, event) {
  const video = ctx.video;
  if (!video || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, select')) return;
  const key = event.key.toLowerCase();
  if (key === ' ' && target?.closest('button, a')) return;
  const seek = (delta) => {
    video.currentTime = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta));
  };
  if (key === ' ' || key === 'k') {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  } else if (key === 'j') seek(-10);
  else if (key === 'l') seek(10);
  else if (key === 'f') {
    if (document.fullscreenElement) document.exitFullscreen();
    else video.requestFullscreen?.();
  } else if (key === 'm') video.muted = !video.muted;
  else return;
  event.preventDefault();
  event.stopPropagation();
}

// ---------- Anmelden ----------

// auto: erst still erneuern (ohne Tippen), wenn jemand schon angemeldet war. Nach einem Fehlschlag auto: false, sonst gäbe es eine Schleife.
function showSignIn(message = '', { auto = true } = {}) {
  state.renderId += 1;
  state.teardown?.();
  state.teardown = null;
  document.body.dataset.locked = '';
  document.title = 'Anmelden | Heimkino';
  if (!isConfigured()) {
    view.replaceChildren(signHead(), stateBlock({
      title: 'Noch nicht mit OneDrive verbunden',
      text: 'Für die Verbindung fehlt noch die Anwendungs-ID von Microsoft (in handy-app/config.js). Bis dahin zeigt die Demo, wie die App aussieht.',
      actions: [button('Demo ansehen', startDemo)],
    }));
    return;
  }
  if (auto && canSilentLogin()) {
    renewSilently();
    return;
  }
  const signIn = button('Bei Microsoft anmelden', async (event) => {
    event.currentTarget.disabled = true;
    try {
      await login();
    } catch (err) {
      showSignIn(err.message);
    }
  });
  view.replaceChildren(
    signHead(),
    h(
      'div',
      { class: 'page' },
      h(
        'div',
        { class: 'container' },
        h(
          'div',
          { class: 'state state--center' },
          h('h1', { text: 'Mit OneDrive verbinden' }),
          h('p', { text: 'Melde dich mit deinem privaten Microsoft-Konto an, das Zugriff auf den Bibliotheksordner hat. Die Anmeldung erfolgt direkt bei Microsoft. Heimkino sieht dein Passwort nie und darf nur lesen.' }),
          message && h('p', { class: 'help', dataset: { tone: 'error' }, role: 'alert', text: message }),
          h('div', { class: 'actions' }, signIn),
        ),
      ),
    ),
  );
}

// Microsoft kennt dich im Browser meist noch: Dann kommt die Anmeldung ohne Tippen zurück.
// Geht das nicht (oder dauert es zu lange), erscheint der normale "Anmelden"-Knopf.
function renewSilently() {
  view.replaceChildren(signHead(), stateBlock({ title: 'Einen Moment ...', text: 'Die Anmeldung wird erneuert.' }));
  const fallback = window.setTimeout(() => showSignIn('', { auto: false }), 8000);
  login({ silent: true }).catch(() => {
    window.clearTimeout(fallback);
    showSignIn('', { auto: false });
  });
}

function startDemo() {
  storageSet('sessionStorage', MODE_KEY, 'demo');
  state.source = demo;
  setLibrary(null);
  document.body.removeAttribute('data-locked');
  boot();
}

function endDemo() {
  storageSet('sessionStorage', MODE_KEY, null);
  window.location.replace(window.location.pathname);
}

// ---------- Ablauf ----------

window.addEventListener('heimkino-update-state', () => {
  if (state.route.name === 'profile' && !document.body.hasAttribute('data-locked')) document.querySelector('.profile__version')?.replaceWith(versionFooter());
});

function render() {
  state.teardown?.();
  state.teardown = null;
  state.renderId += 1;
  if (state.route.name === 'library') state.listHash = '#/';
  else if (state.route.name === 'watchlist') state.listHash = '#/meine-liste';
  else if (state.route.name === 'continue') state.listHash = '#/weitersehen';
  else if (state.route.name === 'search') state.listHash = searchHash(state.route);
  document.body.dataset.view = state.route.name;
  markTab();
  if (state.route.name === 'watch') renderWatch(state.route.id, state.renderId);
  else if (state.route.name === 'title') renderTitle(state.route.key, state.renderId);
  else if (state.route.name === 'search') renderSearch();
  else if (state.route.name === 'profile') renderProfile();
  else if (state.route.name === 'board') {
    document.title = 'Filmwünsche | Heimkino';
    const token = state.renderId;
    const mounted = mountBoard({ isDemo: state.source === demo, isCurrent: () => token === state.renderId });
    view.replaceChildren(mounted.element);
    state.teardown = mounted.dispose;
  }
  else if (state.route.name === 'watchlist' || state.route.name === 'continue') renderCollection(state.route.name, state.renderId);
  else renderLibrary();
}

async function refresh() {
  if (!state.source || state.loading) return;
  const session = state.sessionId;
  const pending = loadLibrary();
  if (state.route.name === 'profile') renderProfile(); // zeigt "Lädt ..."
  const ok = await pending;
  if (session !== state.sessionId || document.body.hasAttribute('data-locked')) return;
  renderAfterLibraryUpdate();
  if (ok) announce('Die Bibliothek ist aktuell.');
}

async function boot() {
  const session = state.sessionId;
  state.route = parseRoute();
  markTab();
  view.replaceChildren(skeleton());

  const wantsDemo = new URLSearchParams(window.location.search).has('demo') || storageGet('sessionStorage', MODE_KEY) === 'demo';
  if (wantsDemo) {
    storageSet('sessionStorage', MODE_KEY, 'demo');
    state.source = demo;
  } else {
    let outcome = 'none';
    try {
      outcome = await completeLogin();
      if (session !== state.sessionId) return;
    } catch (err) {
      if (session !== state.sessionId) return;
      showSignIn(err instanceof AuthError ? err.message : 'Die Anmeldung hat nicht geklappt. Versuch es noch einmal.', { auto: false });
      return;
    }
    if (!isConfigured() || !hasSession()) {
      showSignIn('', { auto: outcome !== 'silent-failed' });
      return;
    }
    state.source = oneDrive;
    try {
      const owner = await oneDrive.accountId();
      if (session !== state.sessionId) return;
      await restoreHomeSession(owner);
      if (session !== state.sessionId) return;
    } catch { /* OneDrive loading still handles authentication/network failures below. */ }
    if (outcome === 'signed-in') storageSet('localStorage', CACHE_KEY, null);
    if (!state.library) setLibrary(readCache()); // sofort den letzten Stand zeigen, dann auffrischen
  }

  document.body.removeAttribute('data-locked');
  if (state.library) render();
  const ok = await loadLibrary();
  if (session !== state.sessionId || document.body.hasAttribute('data-locked')) return;
  if (ok) {
    const account = await state.source.account().catch(() => '');
    if (session !== state.sessionId || document.body.hasAttribute('data-locked')) return;
    state.account = account;
  }
  renderAfterLibraryUpdate();
}

function renderAfterLibraryUpdate() {
  if (state.route.name === 'watch' && state.teardown) return;
  if (state.route.name === 'board' && state.teardown) return;
  render();
}

function invalidateSession() {
  forgetHomeSession();
  homeServer.disconnect();
  state.sessionId += 1;
  state.renderId += 1;
  state.teardown?.();
  state.teardown = null;
  state.source = null;
  setLibrary(null);
  state.account = '';
  state.error = null;
  state.loading = false;
  storageSet('localStorage', CACHE_KEY, null);
}

onSessionChange(() => {
  if (state.source === demo) return;
  invalidateSession();
  showSignIn('Die Anmeldung wurde in einem anderen Fenster geändert. Bitte hier erneut anmelden.', { auto: false });
});

window.addEventListener('hashchange', () => {
  if (document.body.hasAttribute('data-locked')) return;
  state.route = parseRoute();
  state.listNotice = null;
  render();
  window.scrollTo({ top: 0 });
});
window.addEventListener('pagehide', (event) => {
  if (event.persisted) state.savePlayback?.(); // BFCache stellt denselben Player samt Bedienung wieder her
  else state.teardown?.();
});

boot();
