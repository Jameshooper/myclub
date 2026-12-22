// The maiklubi CLI needs a saved profile (members + clubs) for every events/summary command; the
// MAIKLUBI_EMAIL/PASSWORD env vars alone only log in. `maiklubi login` is interactive, so do the same
// steps here non-interactively: log in, discover members/clubs, save the profile to the config path.
import { MyClubSession } from "maiklubi/dist/session.js";
import { parseClubsFromHome } from "maiklubi/dist/parsers.js";
import { clubsToMembers } from "maiklubi/dist/setup.js";
import { loadConfig, saveConfig, obfuscateSecret } from "maiklubi/dist/config.js";

export async function bootstrapProfile({ email, password, log = console.error, makeSession = () => new MyClubSession() } = {}) {
  email = (email ?? process.env.MAIKLUBI_EMAIL ?? "").trim();
  password = password ?? process.env.MAIKLUBI_PASSWORD;
  if (!email || !password) { log("bootstrap: email/password not set in the add-on configuration"); return null; }
  try {
    const session = makeSession();
    await session.login(email, password);
    const { clubs } = parseClubsFromHome(await session.fetchPage("https://id.myclub.fi/flow/home"));
    const members = clubsToMembers(clubs);
    if (!members.length) { log("bootstrap: logged in but found no members/clubs"); return false; }
    const config = await loadConfig();
    config.profiles = (config.profiles ?? []).filter((p) => p.id !== email);
    config.profiles.push({ id: email, email, passwordObfuscated: obfuscateSecret(password), members, lastUsedAt: new Date().toISOString() });
    config.lastProfileId = email;
    await saveConfig(config);
    log(`bootstrap: saved ${members.length} member(s): ${members.map((m) => m.name).join(", ")}`);
    return true;
  } catch (e) {
    log(`bootstrap: login/discovery failed: ${String(e.message ?? e).slice(0, 200)}`);
    return false;
  }
}

const MINUTES = [1, 5, 15, 60];
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* Keeps signing in until it works. The gaps grow to an hour, so a wrong password is not sent to
 * myclub over and over. null from bootstrap means there is nothing to sign in with. */
export async function retryBootstrap({ bootstrap = bootstrapProfile, onReady = () => {}, wait = pause } = {}) {
  for (let i = 0; ; i++) {
    const ok = await bootstrap();
    if (ok) { onReady(); return true; }
    if (ok === null) return false;
    await wait(MINUTES[Math.min(i, MINUTES.length - 1)] * 60_000);
  }
}
