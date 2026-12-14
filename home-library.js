const normalize = (value) => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const name = (item) => normalize(item.query?.name || item.title);
const kind = (item) => item.query?.kind ?? 'movie';
const yearMatches = (a, b) => !a.query?.year || !b.query?.year || a.query.year === b.query.year;

export function mergeLibraries(base, home) {
  if (!home) return base;
  const items = base.items.map((item) => ({ ...item })), meta = { ...base.meta }, original = [...items];
  let duplicates = 0;
  const seriesGroups = new Map();
  const homeGroups = new Map();
  for (const item of original.filter((i) => kind(i) === 'tv')) {
    const groups = seriesGroups.get(name(item)) ?? new Map(); groups.set(item.metaKey, item); seriesGroups.set(name(item), groups);
  }
  for (const item of home.items.filter((i) => kind(i) === 'tv')) {
    const groups = homeGroups.get(name(item)) ?? new Map(); groups.set(item.metaKey, item); homeGroups.set(name(item), groups);
  }
  for (const next of home.items) {
    const seriesCandidates = [...(seriesGroups.get(name(next))?.values() ?? [])].filter((item) => yearMatches(item, next));
    const reverseSeries = seriesCandidates.length === 1 ? [...(homeGroups.get(name(next))?.values() ?? [])].filter((item) => yearMatches(item, seriesCandidates[0])) : [];
    const series = seriesCandidates.length === 1 && reverseSeries.length === 1 ? seriesCandidates[0] : null;
    const candidates = original.filter((item) => kind(item) === kind(next) && name(item) === name(next) && yearMatches(item, next));
    const sameEpisode = kind(next) === 'tv' ? candidates.filter((item) => (item.query?.season ?? 1) === (next.query?.season ?? 1) && item.episode === next.episode) : candidates;
    const reverse = sameEpisode.length === 1 ? home.items.filter((item) => kind(item) === kind(next) && name(item) === name(sameEpisode[0]) && yearMatches(item, sameEpisode[0]) &&
      (kind(next) !== 'tv' || ((item.query?.season ?? 1) === (next.query?.season ?? 1) && item.episode === next.episode))) : [];
    // Missing years may never join a remake or an ambiguous episode/series.
    if (sameEpisode.length === 1 && reverse.length === 1 && !sameEpisode[0].home && (kind(next) !== 'tv' || series)) {
      sameEpisode[0].home = { ...(next.home ?? { id: next.id }) }; duplicates += 1;
      if (!meta[sameEpisode[0].metaKey] && home.meta?.[next.metaKey]) meta[sameEpisode[0].metaKey] = home.meta[next.metaKey];
    } else {
      const target = kind(next) === 'tv' ? series : null;
      items.push({ ...next, homeOnly: true, ...(target ? { metaKey: target.metaKey } : {}) });
      if (!target && home.meta?.[next.metaKey]) meta[next.metaKey] = home.meta[next.metaKey];
    }
  }
  return { ...base, items, meta, duplicates };
}
