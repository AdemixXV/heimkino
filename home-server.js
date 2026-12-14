import { buildLibrary } from './titles.js?v=5a5d459356';

const ADDRESS_KEY = 'heimkino-handy:v1:home-address';
export function serverAddress(value) {
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new Error('Bitte die HTTPS-Adresse deines Tailscale-Servers eingeben.'); }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.ts.net') || url.username || url.password || url.port || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Bitte eine reine HTTPS-Tailscale-Adresse ohne Pfad oder Zugangsdaten eingeben.');
  }
  return url.origin;
}
const safeName = (value) => String(value ?? '').replace(/[\/\\]/g, ' ').trim();
const code = encodeURIComponent;
const cancelled = () => Object.assign(new Error('Filmstart abgebrochen.'), { name: 'AbortError' });

export class HomeServer {
  constructor({ fetcher = (...args) => fetch(...args), storage = null } = {}) {
    this.fetcher = fetcher; this.storage = storage; this.generation = 0;
    this.token = null; this.userId = null; this.serverId = null; this.address = ''; this.status = 'Nicht verbunden';
    this.deviceId = globalThis.crypto?.randomUUID?.() ?? `heimkino-${Math.random().toString(36).slice(2)}`;
    this.count = 0; this.duplicates = 0;
    try { const address = storage?.getItem(ADDRESS_KEY); if (address) this.address = serverAddress(address); } catch {}
  }
  get connected() { return Boolean(this.token && this.userId); }
  sessionRecord() {
    if (!this.connected || !this.owner) return null;
    return { schema: 1, owner: this.owner, address: this.address, userId: this.userId, serverId: this.serverId, token: this.token, deviceId: this.deviceId };
  }
  restoreRecord(record, owner) {
    if (record?.schema !== 1 || record.owner !== owner || !owner) return false;
    try { serverAddress(record.address); } catch { return false; }
    if (![record.owner, record.userId, record.serverId, record.deviceId].every((id) => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(id)) ||
        typeof record.token !== 'string' || !record.token.length || record.token.length > 8192 || /["\r\n]/.test(record.token)) return false;
    this.generation += 1;
    for (const field of ['owner', 'address', 'userId', 'serverId', 'token', 'deviceId']) this[field] = record[field];
    this.remembered = true; this.rememberStatus = 'saved'; this.status = 'Heimserver-Anmeldung wiederhergestellt'; return true;
  }
  ensure(generation, address = this.address) {
    if (generation !== this.generation || address !== this.address) throw new Error('Die Heimserver-Anmeldung wurde geändert.');
  }
  disconnect() {
    this.generation += 1; this.token = null; this.userId = null; this.serverId = null;
    this.status = 'Nicht verbunden'; this.count = 0; this.duplicates = 0;
    this.remembered = false; this.onSessionChange?.(false);
  }
  async request(path, { method = 'GET', body, timeout = 12000, signal } = {}) {
    const generation = this.generation, address = this.address, token = this.token;
    const url = new URL(path, `${address}/`);
    if (url.origin !== address || url.username || url.password) throw new Error('Ungültige Heimserver-Adresse.');
    if (signal?.aborted) throw cancelled();
    const controller = new AbortController(); let timedOut = false;
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
    try {
      const headers = { Authorization: `MediaBrowser Client="Heimkino", Device="Browser", DeviceId="${this.deviceId}", Version="1.11.0"${token ? `, Token="${token}"` : ''}` };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const res = await this.fetcher(url.href, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal });
      if (signal?.aborted) throw cancelled();
      if (generation !== this.generation) throw new Error('Die Heimserver-Anmeldung wurde geändert.');
      if (res.status === 401) { this.disconnect(); this.status = 'Bitte erneut am Heimserver anmelden.'; throw new Error(this.status); }
      if (!res.ok) throw new Error(res.status === 403 ? 'Dieser Jellyfin-Nutzer hat hier keine Berechtigung.' : `Der Heimserver antwortet mit Fehler ${res.status}.`);
      const data = await res.json();
      if (generation !== this.generation) throw new Error('Die Heimserver-Anmeldung wurde geändert.');
      return data;
    } catch (error) {
      if (signal?.aborted) throw cancelled();
      if (timedOut) throw new Error(path.includes('/PlaybackInfo') ? 'Der Heimserver hat innerhalb von 120 Sekunden keine Abspielinformationen geliefert. Die Vorbereitung dauert zu lange; bitte erneut versuchen.' : 'Der Heimserver hat nicht rechtzeitig geantwortet. Bitte Verbindung prüfen.');
      if (error instanceof TypeError || error.name === 'AbortError') throw new Error('Heimserver nicht erreichbar. Tailscale, Netzwerkfreigabe und Server-CORS prüfen.');
      throw error;
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
  }
  async probe() {
    if (!this.address) throw new Error('Bitte zuerst die Serveradresse eingeben.');
    const info = await this.request('/System/Info/Public', { timeout: 2500 });
    if (!info?.Id || !info.Version) throw new Error('Unter dieser Adresse antwortet kein passender Jellyfin-Server.');
    return info;
  }
  async connect(address, username, password) {
    const valid = serverAddress(address);
    if (!username?.trim() || !password) throw new Error('Bitte Jellyfin-Benutzername und Passwort eingeben.');
    this.disconnect(); this.address = valid;
    try { this.storage?.setItem(ADDRESS_KEY, valid); } catch {}
    const generation = this.generation;
    const info = await this.probe();
    this.ensure(generation, valid);
    const result = await this.request('/Users/AuthenticateByName', { method: 'POST', body: { Username: username.trim(), Pw: password } });
    this.ensure(generation, valid);
    if (!result.AccessToken || !result.User?.Id || /["\r\n]/.test(result.AccessToken)) throw new Error('Jellyfin hat keine gültige Anmeldung geliefert.');
    this.token = result.AccessToken; this.userId = result.User.Id; this.serverId = info.Id;
    this.status = 'Heimserver verbunden';
    this.onSessionChange?.(true);
  }
  mediaUrl(path, params = {}) {
    const url = new URL(path, `${this.address}/`);
    if (!this.connected || url.origin !== this.address || url.username || url.password || url.hash) throw new Error('Ungültige Heimserver-Abspieladresse.');
    for (const key of [...url.searchParams.keys()]) if (['api_key', 'apikey', 'token', 'access_token'].includes(key.toLowerCase())) url.searchParams.delete(key);
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    url.searchParams.set('ApiKey', this.token);
    return url.href;
  }
  async library() {
    if (!this.connected) return null;
    const generation = this.generation;
    await this.probe();
    this.ensure(generation);
    const records = [];
    for (let start = 0; ; start += 200) {
      const params = new URLSearchParams({ userId: this.userId, Recursive: 'true', IncludeItemTypes: 'Movie,Episode,Series', Fields: 'MediaSources,MediaStreams,Overview,Genres,Taglines,OriginalTitle,DateCreated', StartIndex: String(start), Limit: '200' });
      const page = await this.request(`/Items?${params}`);
      this.ensure(generation);
      const items = page.Items ?? []; records.push(...items);
      if (items.length < 200 || records.length >= page.TotalRecordCount) break;
      if (start >= 100000) throw new Error('Die Heimserver-Bibliothek ist für diese Ansicht zu groß.');
    }
    if (generation !== this.generation) throw new Error('Die Heimserver-Anmeldung wurde geändert.');
    const entries = records.filter((r) => r.Id && r.Name && ['Movie', 'Episode'].includes(r.Type)).map((r) => {
      const series = safeName(r.SeriesName || r.Name), title = safeName(r.Name);
      const season = r.ParentIndexNumber ?? 1, episode = r.IndexNumber ?? 0;
      return { id: `home:${this.serverId}:${r.Id}`, rootIndex: 9000, rootLabel: 'Heimserver',
        parts: r.Type === 'Episode' ? [`${series}`, `Staffel ${season}`, `${series} S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}.mp4`] : [`${title}${r.ProductionYear ? ` (${r.ProductionYear})` : ''}.mp4`],
        duration: (r.RunTimeTicks ?? 0) / 10000000, size: r.MediaSources?.[0]?.Size ?? 0, modified: r.DateCreated ?? null,
        thumb: this.mediaUrl(`/Items/${code(r.SeriesId || r.Id)}/Images/Primary`, { maxWidth: 500, tag: r.SeriesPrimaryImageTag || r.ImageTags?.Primary }) };
    });
    const byId = new Map(records.map((r) => [`home:${this.serverId}:${r.Id}`, r]));
    const seriesYears = new Map(records.filter((r) => r.Type === 'Series').map((r) => [r.Id, r.ProductionYear ?? null]));
    const items = buildLibrary(entries), meta = {};
    for (const item of items) {
      const r = byId.get(item.id);
      item.homeOnly = true; item.home = { id: r.Id }; item.ext = r.Container?.toUpperCase() || 'VIDEO';
      // Jellyfin has reliable series identity; episode air dates must not split a series by year.
      if (r.Type === 'Episode') {
        item.metaKey = `home:${this.serverId}:series:${r.SeriesId || safeName(r.SeriesName)}`;
        item.query = { kind: 'tv', name: r.SeriesName || r.Name, year: seriesYears.get(r.SeriesId) ?? null, season: r.ParentIndexNumber ?? 1 }; item.episode = r.IndexNumber ?? 0;
      } else item.query = { kind: 'movie', name: r.Name, year: r.ProductionYear ?? null };
      if (!meta[item.metaKey]) meta[item.metaKey] = { kind: item.query.kind, title: r.Type === 'Episode' ? r.SeriesName || r.Name : r.Name, year: item.query.year, genres: r.Genres ?? [], overview: r.Type === 'Episode' ? '' : r.Overview || '', poster: item.thumb, runtime: item.duration / 60, tmdbRating: r.CommunityRating ?? null };
      if (r.Type === 'Episode') {
        const seasons = meta[item.metaKey].seasons ??= {}, season = seasons[item.query.season] ??= { episodes: {} };
        season.episodes[item.episode] = { title: r.Name, overview: r.Overview || '' };
      }
    }
    this.count = items.length; this.status = 'Heimserver verbunden';
    return { items, meta };
  }
  async playUrl(id, { signal } = {}) {
    if (!this.connected) throw new Error('Bitte am Heimserver anmelden und Tailscale einschalten.');
    const generation = this.generation;
    const nativeHls = Boolean(globalThis.document?.createElement('video').canPlayType?.('application/vnd.apple.mpegurl'));
    const info = await this.request(`/Items/${code(id)}/PlaybackInfo?userId=${code(this.userId)}`, { method: 'POST', timeout: 120000, signal, body: {
      UserId: this.userId, IsPlayback: true, AutoOpenLiveStream: true, MaxStreamingBitrate: 12000000,
      DeviceProfile: { Name: 'Heimkino', MaxStreamingBitrate: 12000000,
        DirectPlayProfiles: [{ Container: 'mp4,m4v', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac,mp3' }],
        TranscodingProfiles: [{ Container: nativeHls ? 'ts' : 'mp4', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: nativeHls ? 'hls' : 'http', Context: 'Streaming', MaxAudioChannels: '2' }],
        SubtitleProfiles: [{ Format: 'srt', Method: 'Encode' }, { Format: 'ass', Method: 'Encode' }] }
    } });
    this.ensure(generation);
    if (info.ErrorCode) {
      const reason = /^[A-Za-z0-9_]{1,60}$/.test(String(info.ErrorCode)) ? String(info.ErrorCode) : 'Unbekannt';
      throw new Error(`Jellyfin hat den Filmstart abgelehnt (${reason}).`);
    }
    const source = info.MediaSources?.find((s) => s.SupportsDirectPlay || s.TranscodingUrl);
    if (!source?.Id) throw new Error('Jellyfin liefert keine passende Medienquelle für dieses Gerät.');
    if (source.SupportsDirectPlay) return this.mediaUrl(`/Videos/${code(id)}/stream.mp4`, { Static: true, MediaSourceId: source.Id, DeviceId: this.deviceId, PlaySessionId: info.PlaySessionId });
    const url = this.mediaUrl(source.TranscodingUrl, { MediaSourceId: source.Id, DeviceId: this.deviceId, PlaySessionId: info.PlaySessionId });
    if (!nativeHls && /\.m3u8(?:\?|$)/i.test(url)) throw new Error('Dieser Browser unterstützt den angebotenen HLS-Stream noch nicht. Bitte die Heimkino-APK verwenden.');
    return url;
  }
}
let storage = null;
try { storage = globalThis.window?.localStorage; } catch {}
export const homeServer = new HomeServer({ storage });
