import { h } from './dom.js?v=5a5d459356';
import { homeServer, serverAddress } from './home-server.js?v=5a5d459356';

export function mountHomeServer({ onChange = async () => {} } = {}) {
  const root = h('section', { class: 'panel home-server', 'aria-label': 'Heimserver' });
  let busy = false, disposed = false, probeGeneration = 0;
  let status, vpnStatus, vpnButton, rememberedStatus;
  const current = () => !disposed && root.isConnected;
  const button = (text, onclick) => h('button', { type: 'button', class: 'btn btn--quiet', text, onclick });
  const vpnText = () => window.heimkinoHome?.vpnActive === true ? 'Android-VPN ist aktiv.' : window.heimkinoHome?.vpnActive === false ? 'Android-VPN ist nicht aktiv.' : 'VPN-Status hier nicht verfügbar. Die Serverprüfung zeigt, ob dein Heimserver erreichbar ist.';
  const vpnButtonText = () => window.heimkinoHome?.vpnActive === true ? 'Tailscale öffnen' : 'Tailscale einschalten';
  const rememberText = () => homeServer.remembered ? 'Anmeldung auf diesem Handy verschlüsselt gemerkt.'
    : homeServer.rememberStatus === 'error' ? 'Die Anmeldung konnte nicht dauerhaft gespeichert werden. Bitte erneut verbinden.'
    : window.heimkinoHomeSession?.save ? (homeServer.connected ? 'Anmeldung wird auf diesem Handy gespeichert …' : 'Nach dem Verbinden bleibt die Anmeldung auf diesem Handy verschlüsselt gespeichert.')
    : 'Zum Merken der Anmeldung bitte APK1.11.0 oder neuer installieren. Im Browser bleibt die Anmeldung vorübergehend.';
  const updateNative = () => {
    if (!current()) return;
    vpnStatus.textContent = vpnText(); vpnButton.textContent = vpnButtonText();
    rememberedStatus.textContent = rememberText();
  };
  function draw() {
    if (disposed) return;
    status = h('p', { role: 'status', 'aria-live': 'polite', text: homeServer.status });
    vpnStatus = h('p', { class: 'help', text: vpnText() });
    rememberedStatus = h('p', { class: 'help', 'aria-live': 'polite', text: rememberText() });
    const address = h('input', { id: 'home-address', type: 'url', value: homeServer.address, placeholder: 'https://dein-server.dein-tailnet.ts.net', required: true, autocomplete: 'url', autocapitalize: 'off', spellcheck: false });
    const username = h('input', { id: 'home-user', type: 'text', required: true, autocomplete: 'username', autocapitalize: 'off', spellcheck: false });
    const password = h('input', { id: 'home-password', type: 'password', required: true, autocomplete: 'current-password' });
    const submit = h('button', { class: 'btn', type: 'submit', text: busy ? 'Verbinden …' : 'Heimserver verbinden', disabled: busy });
    const form = h('form', { class: 'board__form', onsubmit: async (event) => {
      event.preventDefault(); if (busy) return;
      busy = true; submit.disabled = true; submit.textContent = 'Verbinden …';
      const secret = password.value; password.value = '';
      try {
        await homeServer.connect(address.value, username.value, secret);
        if (current()) { await onChange(); if (current()) draw(); }
      } catch (error) { if (current()) status.textContent = error.message; }
      finally { busy = false; if (current()) { submit.disabled = false; submit.textContent = 'Heimserver verbinden'; } }
    } }, h('label', { for: 'home-address', text: 'Serveradresse (Tailscale HTTPS)' }), address,
      h('label', { for: 'home-user', text: 'Jellyfin-Benutzername' }), username,
      h('label', { for: 'home-password', text: 'Jellyfin-Passwort' }), password, submit);
    const check = button('Verbindung prüfen', async () => {
      if (busy) return;
      try { const target = serverAddress(address.value); if (target !== homeServer.address) homeServer.disconnect(); homeServer.address = target; await homeServer.probe(); if (current()) status.textContent = 'Heimserver erreichbar. Bitte verbinden, falls du noch nicht angemeldet bist.'; }
      catch (error) { if (current()) status.textContent = error.message; }
    });
    // A native bridge is optional. Old APKs still get the working login form.
    vpnButton = button(vpnButtonText(), () => {
      if (window.heimkinoHome?.connectVpn) { window.heimkinoHome.connectVpn(); status.textContent = window.heimkinoHome.vpnActive ? 'Tailscale wird geöffnet.' : 'Tailscale-Verbindung wird angefordert.'; }
      else status.textContent = 'Bitte Tailscale am Handy einschalten und hier auf Verbindung prüfen tippen. Mit APK1.10.0 kann Heimkino Tailscale öffnen.';
    });
    root.replaceChildren(h('h2', { text: 'Heimserver' }), status,
      h('p', { class: 'help', text: 'Deine Jellyfin-Filme erscheinen in derselben Bibliothek. OneDrive bleibt verfügbar. Die Serveradresse bleibt auf diesem Gerät.' }),
      rememberedStatus,
      homeServer.connected ? h('div', {}, h('p', { text: `${homeServer.count} Heimserver-Videos · ${homeServer.duplicates} doppelte Videos` }), button('Heimserver trennen', async () => { homeServer.disconnect(); draw(); await onChange(); })) : form,
      vpnStatus, h('div', { class: 'actions' }, vpnButton, check),
      h('details', {}, h('summary', { text: 'Was brauche ich dafür?' }), h('p', { text: 'Einen eigenen Jellyfin-Server mit HTTPS im Tailscale-Netz, einen Jellyfin-Nutzer und die eingerichtete Tailscale-App. Erlaube gegebenenfalls den lokalen Netzwerkzugriff. In der aktuellen APK bleibt die Anmeldung verschlüsselt gespeichert. Heimserver trennen oder Abmelden entfernt sie.' })),
      h('p', { class: 'help', text: 'Testfassung: MP4-Spulen und MKV/Umrechnung bitte auf deinem Handy prüfen. Die echte Server-Abnahme steht noch aus.' }));
  }
  const onResume = async () => {
    if (!current() || busy || document.visibilityState === 'hidden') return;
    window.heimkinoHome?.refresh?.();
    updateNative();
    if (!homeServer.address) return;
    const generation = ++probeGeneration;
    for (let attempt = 0; attempt < 4 && current() && generation === probeGeneration; attempt += 1) {
      try { await homeServer.probe(); if (current() && generation === probeGeneration) { homeServer.status = homeServer.connected ? 'Heimserver verbunden' : 'Heimserver erreichbar – bitte verbinden'; status.textContent = homeServer.status; } return; }
      catch { /* Four checks, each bounded to2.5 seconds; no unbounded VPN loop. */ }
    }
    if (current() && generation === probeGeneration) { homeServer.status = 'Heimserver nicht erreichbar – Tailscale prüfen'; status.textContent = homeServer.status; }
  };
  document.addEventListener('visibilitychange', onResume);
  window.addEventListener('heimkino-home-resume', onResume);
  window.addEventListener('heimkino-home-state', updateNative);
  window.addEventListener('heimkino-home-session-state', updateNative);
  window.addEventListener('heimkino-home-session-ready', updateNative);
  draw();
  window.heimkinoHome?.refresh?.();
  root.dispose = () => { disposed = true; probeGeneration += 1; document.removeEventListener('visibilitychange', onResume); window.removeEventListener('heimkino-home-resume', onResume); window.removeEventListener('heimkino-home-state', updateNative); window.removeEventListener('heimkino-home-session-state', updateNative); window.removeEventListener('heimkino-home-session-ready', updateNative); };
  return root;
}
