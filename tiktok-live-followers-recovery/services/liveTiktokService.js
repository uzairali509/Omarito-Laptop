const axios = require("axios");
const fs = require("fs");
const path = require("path");

/**
 * LIVE TikTok stats service for @omari.to (followers / likes / following / videos)
 * ---------------------------------------------------------------------------------
 * NO DUMMY DATA POLICY — sources in strict order:
 *   Source 1: LIVE scrape of tiktok.com/@omari.to page JSON
 *   Source 2: LIVE mirror API (www.tikwm.com) — free, no token needed
 *   Source 3: LIVE mirror API (countik.com) — free, no token needed.
 *             17-Nov-2026: tikwm ke user/info + user/posts endpoints Cloudflare
 *             challenge ke peechay aa gaye the (403), is liye countik add kiya.
 *   Source 4: accountStatsCache.json (the same cache file the old Apify cron
 *             writes) — so we never invent numbers, worst case we show the
 *             last REAL value and say so via source field.
 *
 * The in-memory cache is short (60s) so the frontend counters feel live.
 * Direct / tikwm wins are written back to accountStatsCache.json
 * (write-through), which keeps the old cron/Apify flow compatible.
 * Countik values are NOT written back — its cache can lag TikTok slightly
 * and we don't want it to overwrite a fresher verified snapshot.
 */

const HANDLE = "omari.to";
const PROFILE_URL = `https://www.tiktok.com/@${HANDLE}`;
// NOTE: www host use karo — tikwm.com (bina www) Cloudflare 403 deta hai
const MIRROR_URL = `https://www.tikwm.com/api/user/posts?unique_id=${HANDLE}&count=1`;
const COUNTIK_URL = `https://countik.com/api/exist/@${HANDLE}`;

const BROWSER_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

// Same cache file that scripts/refreshAccountStats.js and socialRoutes use
const ACCOUNT_STATS_CACHE_FILE = path.join(__dirname, "..", "accountStatsCache.json");

// How long an in-memory value is trusted before re-fetching. 30s = asli
// "live" feel (homepage bhi 30s poll karta hai, to har poll par fresh
// countik/direct/mirror fetch hota hai — stale counter kabhi nahi).
const LIVE_TTL_MS = parseInt(process.env.LIVE_STATS_TTL_SECONDS || "30", 10) * 1000;

// ---------------- in-memory cache ----------------
let memoryCache = {
    at: 0,
    data: null,
};

function readCacheFile() {
    try {
        if (fs.existsSync(ACCOUNT_STATS_CACHE_FILE)) {
            return JSON.parse(fs.readFileSync(ACCOUNT_STATS_CACHE_FILE, "utf8"));
        }
    } catch (e) {
        console.error("[live-stats] Failed to read cache file:", e.message);
    }
    return null;
}

function writeCacheFile(data) {
    try {
        fs.writeFileSync(
            ACCOUNT_STATS_CACHE_FILE,
            JSON.stringify(
                {
                    followers: data.followers,
                    likes: data.likes,
                    views: data.views || 0,
                    updatedAt: Date.now(),
                    source: data.source,
                },
                null,
                2
            )
        );
    } catch (e) {
        console.error("[live-stats] Failed to write cache file:", e.message);
    }
}

/* ---------------- Source 1: live TikTok page scrape ---------------- */

// HARD DEADLINE: TikTok/Cloudflare kabhi kabhi headers bhej kar body ko
// sareezare slow kar dete hain — axios ka timeout akele kaafi nahi.
// AbortController se poori request (headers + body + redirects) par
// absolute cap lagta hai. Default 8s per source.
const LIVE_SOURCE_TIMEOUT_MS = parseInt(process.env.LIVE_STATS_TIMEOUT_MS || "8000", 10);

async function fetchWithDeadline(url, opts = {}, ms = LIVE_SOURCE_TIMEOUT_MS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error("deadline-exceeded")), ms);
    try {
        return await axios.get(url, { ...opts, signal: ctrl.signal });
    } finally {
        clearTimeout(timer);
    }
}

// Promise.race wrapper — kisi bhi source ko us deadline se aage nahi
// bhaihnay dete, warna pehli homepage request hi atak jati hai.
async function withDeadline(promise, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + " deadline")), LIVE_SOURCE_TIMEOUT_MS + 2000);
    });
    try {
        return await Promise.race([promise, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

async function fromTikTokDirect() {
    try {
        const res = await fetchWithDeadline(PROFILE_URL, {
            timeout: 12000,
            headers: {
                "User-Agent": BROWSER_UA,
                "Accept-Language": "en-US,en;q=0.9",
                Referer: "https://www.tiktok.com/",
                Accept: "text/html,application/xhtml+xml",
            },
            // TikTok sometimes answers redirects oddly — follow them
            maxRedirects: 5,
        });

        const html = String(res.data || "");
        const m = html.match(
            /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">(.*?)<\/script>/
        );
        if (!m) return null;

        const data = JSON.parse(m[1]);
        const scope = (data && data.__DEFAULT_SCOPE__) || {};
        const info =
            (scope["webapp.user-detail"] && scope["webapp.user-detail"].userInfo) ||
            (scope["webapp.user-page"] && scope["webapp.user-page"].userInfo) ||
            null;

        const u = info && info.user;
        const s = info && info.stats;
        if (!u || !u.uniqueId) return null;

        // Allowlist guard — only the official account may ever be served
        if (String(u.uniqueId).toLowerCase() !== HANDLE) return null;

        return {
            followers: s && s.followerCount ? s.followerCount : 0,
            likes: s && s.heartCount ? s.heartCount : 0,
            following: s && s.followingCount ? s.followingCount : 0,
            videos: s && s.videoCount ? s.videoCount : 0,
            avatar: u.avatarLarger || u.avatarMedium || u.avatarThumb || null,
            nickname: u.nickname || HANDLE,
            verified: Boolean(u.verified),
            signature: u.signature || "",
            source: "live-tiktok",
            live: true,
        };
    } catch (e) {
        console.log("[live-stats] Direct TikTok scrape failed:", e.message);
        return null;
    }
}

/* ---------------- Source 2: mirror API (tikwm) ---------------- */

async function fromMirror() {
    try {
        const res = await fetchWithDeadline(MIRROR_URL, {
            timeout: 12000,
            headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
        });
        const u = res.data && res.data.data && res.data.data.user;
        if (!u) return null;

        const followers = u.follower_count || 0;
        const likes = u.heart_count || 0;
        if (!followers && !likes) return null;

        return {
            followers,
            likes,
            following: u.following_count || 0,
            videos: u.video_count || 0,
            avatar: u.avatar || null,
            nickname: u.nickname || HANDLE,
            verified: Boolean(u.verified),
            signature: u.signature || "",
            source: "mirror-tikwm",
            live: true,
        };
    } catch (e) {
        console.log("[live-stats] Mirror (tikwm) fetch failed:", e.message);
        return null;
    }
}

/* ---------------- Source 3: countik.com live mirror ---------------- */

async function fromCountik() {
    try {
        const res = await fetchWithDeadline(COUNTIK_URL, {
            timeout: 12000,
            headers: { "User-Agent": BROWSER_UA, Accept: "application/json" },
        });
        const u = res.data && typeof res.data === "object" ? res.data : null;
        if (!u || u.status !== "success") return null;

        // Allowlist guard — only the official account may ever be served
        if (String(u.uniqueId || "").toLowerCase() !== HANDLE) return null;

        const followers = Number(u.followerCount) || 0;
        const likes = Number(u.heartCount) || 0;
        if (!followers && !likes) return null;

        return {
            followers,
            likes,
            following: Number(u.followingCount) || 0,
            videos: 0,
            avatar: u.avatarThumb || null,
            nickname: u.nickname || HANDLE,
            verified: Boolean(u.verified),
            signature: u.signature || "",
            source: "live-countik",
            live: true,
        };
    } catch (e) {
        console.log("[live-stats] Countik fetch failed:", e.message);
        return null;
    }
}

/* ---------------- Source 4: last real value from cache file ---------------- */

function fromCacheFile() {
    const c = readCacheFile();
    if (!c || !c.followers || !c.likes) return null;
    return {
        followers: c.followers,
        likes: c.likes,
        following: 0,
        videos: 0,
        avatar: null,
        nickname: HANDLE,
        verified: true,
        signature: "",
        source: c.source || "cache",
        live: false,
        updatedAt: c.updatedAt || null,
    };
}

/**
 * getLiveStats() — the one call the routes use.
 * Returns { followers, likes, following, videos, avatar, nickname, verified,
 *           signature, source, live, updatedAt, fetchedAt }
 * or null when truly nothing is available.
 */
async function getLiveStats(force = false) {
    const now = Date.now();

    // 1) fresh memory cache
    if (!force && memoryCache.data && now - memoryCache.at < LIVE_TTL_MS) {
        return { ...memoryCache.data, cached: true };
    }

    // 2) live sources — TEENO PARALLEL chalte hain (total wait ~8s, na ke
    //    24s+). Direct ko tarjeeh milti hai, phir tikwm, phir countik —
    //    pehla kamyab + valid source jeetta hai.
    const results = await Promise.allSettled([
        withDeadline(fromTikTokDirect(), "direct"),
        withDeadline(fromMirror(), "mirror"),
        withDeadline(fromCountik(), "countik"),
    ]);

    const direct = results[0].status === "fulfilled" ? results[0].value : null;
    const mirror = results[1].status === "fulfilled" ? results[1].value : null;
    const countik = results[2].status === "fulfilled" ? results[2].value : null;

    let winner =
        (direct && direct.followers && direct.likes && direct) ||
        (mirror && mirror.followers && mirror.likes && mirror) ||
        (countik && countik.followers && countik.likes && countik) ||
        null;

    // MONOTONIC GROWTH GUARD — per-field max (PURANA BUG YAHIN THA):
    // Pehle agar snapshot ke likes live winner ke likes se zyada nikal jate
    // the to POORA live result reject ho jata tha — aur kyunke countik ka
    // heart-cache aksar snapshot se peechay hota hai, winner hamesha reject
    // hota raha → website mahino tak purane snapshot (60.8M) par atki rahi
    // jabke TikTok par 61M ho chuke thay.
    // AB: TikTok ke followers/likes counters kabhi kam NAHI hote (sirf
    // barhte hain), is liye har field apni MAX value rakhta hai — followers
    // aur likes alag-alag. Ye hamesha sab se fresh real value deta hai aur
    // kabhi stuck nahi hota.
    const snap = readCacheFile();
    if (winner && snap) {
        const maxFollowers = Math.max(Number(winner.followers) || 0, Number(snap.followers) || 0);
        const maxLikes = Math.max(Number(winner.likes) || 0, Number(snap.likes) || 0);
        winner = {
            ...winner,
            followers: maxFollowers,
            likes: maxLikes,
            source: (maxFollowers > (Number(snap.followers) || 0) || maxLikes > (Number(snap.likes) || 0))
                ? winner.source          // live ne kuch barhaya — live source ka naam
                : (snap.source || "cache"), // live ne kuch nahi barhaya — snapshot
        };
    }

    if (winner) {
        const data = { ...winner, updatedAt: now, fetchedAt: new Date().toISOString() };
        memoryCache = { at: now, data };
        // WRITE-THROUGH (ab SAB live sources — countik shamil): per-field max
        // guard ki wajah se cache file ki values sirf BARH sakti hain, kam nahi
        // ho saktin — is liye countik bhi safely likh sakte hain. Pehle sirf
        // direct/tikwm likhte the is liye cache file purani atki rehti thi aur
        // monotonic guard usi purani value se sab kuch reject kar deta tha.
        writeCacheFile(data);
        return data;
    }

    // 3) last real value from cache file (never invent numbers)
    const cached = fromCacheFile();
    if (cached) {
        const data = { ...cached, fetchedAt: new Date().toISOString() };
        memoryCache = { at: now, data };
        return data;
    }

    return null;
}

module.exports = {
    getLiveStats,
    readCacheFile,
    writeCacheFile,
    HANDLE,
};
