import { homeServer } from './home-server.js?v=5a5d459356';

// Only the native, trusted-page bridge persists credentials. Browser storage gets no token.
export class HomeSession {
  constructor(home, window) {
    this.home = home; this.window = window; this.revision = 0; this.pending = null;
    home.onSessionChange = (connected) => connected ? this.remember() : this.forget();
    window.heimkinoHomeSessionPayload = () => JSON.stringify({ owner: home.owner, revision: this.revision, record: home.sessionRecord() });
    window.heimkinoReceiveHomeSession = (result) => this.receive(result);
    window.addEventListener?.('heimkino-home-session-ready', () => { if (this.pending?.kind === 'bridge') this.finish(true); });
  }
  notify() {
    this.window.dispatchEvent?.(new Event('heimkino-home-session-state'));
  }
  finish(value) {
    if (!this.pending) return;
    clearTimeout(this.pending.timer); const resolve = this.pending.resolve; this.pending = null; resolve(value);
  }
  async restore(owner) {
    this.finish(false); this.revision += 1; this.home.owner = owner;
    const revision = this.revision;
    if (owner && !this.window.heimkinoHomeSession?.load && /\bwv\b/.test(this.window.navigator?.userAgent ?? '')) {
      await new Promise((resolve) => { this.pending = { kind: 'bridge', resolve, timer: setTimeout(() => this.finish(false), 2000) }; });
      if (revision !== this.revision) return false;
    }
    if (!owner || !this.window.heimkinoHomeSession?.load) return false;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.revision += 1; this.finish(false); }, 4000);
      this.pending = { kind: 'load', timer, resolve };
      try { this.window.heimkinoHomeSession.load(); } catch { this.finish(false); }
    });
  }
  remember() {
    if (!this.window.heimkinoHomeSession?.save) { this.home.rememberStatus = 'temporary'; return false; }
    if (!this.home.sessionRecord()) { this.home.rememberStatus = 'error'; this.notify(); return false; }
    this.finish(false); this.revision += 1; this.home.remembered = false;
    this.home.rememberStatus = 'saving';
    try { this.window.heimkinoHomeSession.save(); return true; }
    catch { this.home.rememberStatus = 'error'; this.notify(); return false; }
  }
  forget(resetOwner = false) {
    this.revision += 1; this.finish(false); this.home.remembered = false; this.home.rememberStatus = 'off';
    if (resetOwner) this.home.owner = null;
    this.window.heimkinoHomeSession?.clear?.(); this.notify();
  }
  receive(result) {
    if (!result || result.revision !== this.revision || result.owner !== this.home.owner) return;
    if (result.mode === 'load') {
      const restored = this.home.restoreRecord(result.record, result.owner);
      this.finish(restored); this.notify();
    } else if (result.mode === 'save') {
      this.home.remembered = result.success === true; this.home.rememberStatus = result.success === true ? 'saved' : 'error'; this.notify();
    }
  }
}
const session = new HomeSession(homeServer, globalThis.window ?? {});
export const restoreHomeSession = (owner) => session.restore(owner);
export const forgetHomeSession = () => session.forget(true);
