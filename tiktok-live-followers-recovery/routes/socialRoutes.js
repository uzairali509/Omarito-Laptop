const express = require("express");
const router = express.Router();
const fs = require("fs");
const path = require("path");
const https = require("https");
const Video = require("../models/Video");
const { fetchFreshThumbnail, isUsable, isStreamUsable } = require("../services/thumbnailService");
const { getRankings, updateRanking } = require("../services/rankingService");
const { getLiveStats } = require("../services/liveTiktokService");
const mongoose = require("mongoose");

// MongoDB down hone par Mongoose queries indefinitely BUFFER karti hain
// (hang) — throw nahi karti. Is liye har optional DB call se pehle
// readyState check karte hain: DB down ho to views=0 / DB-skip karke
// baaqi real data phir bhi serve hota hai.
function dbReady() {
    return mongoose.connection.readyState === 1;
}

// Cache file path for account statistics
const ACCOUNT_STATS_CACHE_FILE = path.join(__dirname, "..", "accountStatsCache.json");

// Read account stats from cache file
function readAccountStatsCache() {
    try {
        if (fs.existsSync(ACCOUNT_STATS_CACHE_FILE)) {
            const data = fs.readFileSync(ACCOUNT_STATS_CACHE_FILE, "utf8");
            return JSON.parse(data);
        }
    } catch (e) {
        console.error("[tiktok-data] Failed to read cache file:", e.message);
    }
    return null;
}

// Write account stats to cache file
function writeAccountStatsCache(data) {
    try {
        fs.writeFileSync(ACCOUNT_STATS_CACHE_FILE, JSON.stringify(data, null, 2));
    } catch (e) {
        console.error("[tiktok-data] Failed to write cache file:", e.message);
    }
}

// Load cache from file on startup (NO static baselines)
let tiktokProfileCache = readAccountStatsCache() || {
    followers: 0,
    likes: 0,
    views: 0,
    updatedAt: null,
    source: "none"
};

// =======================
// ALLOWLIST & HELPERS
// =======================

// Only these TikTok accounts may ever appear in any response
const ALLOWED_USERNAMES = ["omari.to", "dilandyalieva", "hello.safia"];

// YouTube creators that may EVER appear in any response (sidebars, feeds, notifications).
// Sirf Omarito, Dylan aur Sufiya ke YouTube channels allowed hain —
// DB mein agar kisi aur channel ki video pari ho to wo kahin show nahi hogi.
const ALLOWED_YOUTUBE_CREATORS = [
    /omari/i,                          // Omari.to / Omarito (username "Omari.to", creator "Omar")
    /omar\.to/i,                       // explicit handle safety
    /dylan|diland/i,                   // Dylan (@dilandyalieva)
    /safiya|sufiya|safia/i             // Sufiya (@hello.safia)
];

// Build a $or match stage over username + creator for YouTube documents.
// Random channels (MrBeast, news channels, etc.) fail this and never leave the DB.
function youtubeCreatorMatchStage() {
    return {
        $or: ALLOWED_YOUTUBE_CREATORS.flatMap(rx => [
            { username: rx },
            { creator: rx }
        ])
    };
}

// Official playlist IDs for @omari.to — used by grid, upnext, and backfill
const OFFICIAL_PLAYLIST_IDS = {
    "7433667529204828933": "OMARITO.WOW",
    "7433396735386405638": "OMARITO.WORLD",
    "7433392358749653766": "OMARITO.CHEF"
};

// Legacy name strings accepted from the URL (?playlist=Omarito.World)
// Mapped to their official numeric IDs so old links keep working.
const PLAYLIST_NAME_TO_ID = {
    "Omarito.World": "7433396735386405638",
    "Omarito.Wow":   "7433667529204828933",
    "Omarito.Chef":  "7433392358749653766",
    "omarito.world": "7433396735386405638",
    "omarito.wow":   "7433667529204828933",
    "omarito.chef":  "7433392358749653766"
};

// Build a regex that matches webVideoUrl for a specific creator handle.
// Anchored to the TikTok URL pattern so lookalikes (@omor2.011, @omari.to005)
// can never match.
function handleRegex(username) {
    const clean = String(username || "").replace(/^@/, "").toLowerCase().trim();
    // Escape dots for regex: omari.to -> omari\.to
    const escaped = clean.replace(/\./g, "\\.");
    return new RegExp(`tiktok\\.com/@${escaped}/video/`, "i");
}

// =======================
// GET /youtube-channel-videos
// YouTube channel ki SARI videos — bina API key ke! Channel ke /videos aur
// /shorts tabs ka HTML scrape karke ytInitialData se sab items nikalte hain.
// Continuation pagination se pehle page se aage bhi videos load hoti hain.
// Query: ?type=videos|shorts|all  (default: all)
// 30 min ka file cache taake har request par YouTube na kharaab ho.
// Data 100% asli hai — invent kuch nahi hota.
// =======================

// Sirf in creators ke channels scrape honge (allowlist — koi random channel nahi)
// NOTE: scrape HANDLE se hota hai (@Omari_to).
const YOUTUBE_CHANNELS = {
    omar: {
        handle: "@Omari_to",
        label: "Omari_to"
    }
    // dylan / sufiya ke YouTube channels abhi nahi hain — milne par yahan add
};

const YOUTUBE_CHANNEL_CACHE_FILE = path.join(__dirname, "..", "youtubeChannelCache.json");
const YOUTUBE_CHANNEL_TTL_MS = 30 * 60 * 1000; // 30 minutes
let youtubeChannelMem = { at: 0, data: null };

function readYoutubeChannelCache() {
    try {
        if (fs.existsSync(YOUTUBE_CHANNEL_CACHE_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(YOUTUBE_CHANNEL_CACHE_FILE, "utf8"));
            if (parsed && Array.isArray(parsed.videos)) return parsed;
        }
    } catch (e) { /* corrupt cache — re-scrape karo */ }
    return null;
}

function writeYoutubeChannelCache(data) {
    try { fs.writeFileSync(YOUTUBE_CHANNEL_CACHE_FILE, JSON.stringify(data)); } catch (e) {}
}

// ytInitialData JSON ko page HTML se nikaalo
function extractYtInitialData(html) {
    const m = String(html || "").match(/var ytInitialData = ({.*?});<\/script>/);
    return m ? JSON.parse(m[1]) : null;
}

function walkYt(obj, key, out) {
    if (!obj || typeof obj !== "object") return;
    if (Array.isArray(obj)) {
        for (const v of obj) walkYt(v, key, out);
        return;
    }
    if (key in obj) out.push(obj[key]);
    for (const v of Object.values(obj)) walkYt(v, key, out);
}

// Channel /videos tab ke lockups → regular videos (title, views, age, duration)
function parseRegularVideos(data) {
    const lockups = [];
    walkYt(data, "lockupViewModel", lockups);
    return lockups.map(lv => {
        const id = lv.contentId || "";
        let title = "", viewsText = "", publishedText = "", duration = "";
        const md = (lv.metadata || {}).lockupMetadataViewModel || {};
        const t = md.title || {};
        title = typeof t === "string" ? t : (t.content || "");
        const rows = ((md.metadata || {}).contentMetadataViewModel || {}).metadataRows || [];
        for (const row of rows) {
            for (const part of row.metadataParts || []) {
                const tx = (part.text || {}).content || "";
                const label = part.accessibilityLabel || "";
                if (part.leadingIcon && part.leadingIcon.name === "PLAY_ARROW_OUTLINED") viewsText = tx;
                else if (/views/i.test(label)) viewsText = tx;
                else if (/ago|streamed/i.test(label)) publishedText = tx;
            }
        }
        try {
            const overlays = lv.contentImage.thumbnailViewModel.overlays || [];
            for (const o of overlays) {
                for (const b of o.thumbnailBottomOverlayViewModel?.badges || []) {
                    const tx = b.thumbnailBadgeViewModel?.text || "";
                    if (/^\d+(:\d+)+$/.test(tx)) duration = tx;
                }
            }
        } catch (e) { /* overlay optional hai */ }
        return { id, title, viewsText, publishedText, duration, isShort: false };
    }).filter(v => v.id);
}

// Channel /shorts tab ke lockups → shorts (reelWatchEndpoint.videoId)
function parseShortVideos(data) {
    const lockups = [];
    walkYt(data, "shortsLockupViewModel", lockups);
    const seen = new Set();
    const out = [];
    for (const lv of lockups) {
        let id = "";
        try { id = lv.onTap.innertubeCommand.reelWatchEndpoint.videoId || ""; } catch (e) {}
        if (!id) {
            const m = JSON.stringify(lv.onTap || {}).match(/\/shorts\/([\w-]{11})/);
            id = m ? m[1] : "";
        }
        if (!id || seen.has(id)) continue;
        seen.add(id);
        let title = "";
        try {
            const t = lv.metadata.lockupMetadataViewModel.title;
            title = typeof t === "string" ? t : (t.content || "");
        } catch (e) {}
        if (!title) title = String(lv.accessibilityText || "").split(",")[0] || "";
        out.push({ id, title, viewsText: "", publishedText: "", duration: "", isShort: true });
    }
    return out;
}

// "1mo ago" → minutes, sorting ke liye (missing → Infinity = sabse peechay)
// NOTE: "mo" (month) ko "m" (minute) se PEHLE check hota hai warna YouTube ka
// "1mo ago" ghalat 1 minute ban jata aur sorting ulti ho jati.
function ageToMinutes(text) {
    const m = String(text || "").match(/(\d+)\s*(sec|min|hour|day|week|month|year|mo|y|s|m|h|d|w)/i);
    if (!m) return Infinity;
    const n = Number(m[1]);
    const u = m[2].toLowerCase();
    const mult = { sec: 1 / 60, s: 1 / 60, min: 1, m: 1, hour: 60, h: 60, day: 1440, d: 1440,
        week: 10080, w: 10080, month: 43800, mo: 43800, year: 525600, y: 525600 };
    return n * (mult[u] || Infinity);
}

// YouTube browse API POST (continuation token ke liye)
function ytHttpsPostJson(url, bodyObj) {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify(bodyObj);
        const req = https.request(
            url,
            {
                method: "POST",
                timeout: 25000,
                headers: {
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
                    "Accept-Language": "en-US,en;q=0.9",
                    "Content-Type": "application/json",
                    "Content-Length": Buffer.byteLength(data),
                    "Origin": "https://www.youtube.com",
                    "Referer": "https://www.youtube.com/"
                }
            },
            (res) => {
                let body = "";
                res.setEncoding("utf8");
                res.on("data", (chunk) => (body += chunk));
                res.on("end", () => resolve(body));
            }
        );
        req.on("timeout", () => { req.destroy(); reject(new Error("YouTube POST timed out")); });
        req.on("error", reject);
        req.write(data);
        req.end();
    });
}

function ytParseYouTubeJson(text) {
    try {
        let cleaned = String(text || "");
        if (cleaned.startsWith(")]}'")) cleaned = cleaned.substring(4);
        return JSON.parse(cleaned);
    } catch (e) { return null; }
}

// Parsed data se sab continuation tokens nikalo
function ytExtractContinuations(data) {
    const tokens = [];
    function walk(obj) {
        if (!obj || typeof obj !== "object") return;
        if (Array.isArray(obj)) { obj.forEach(walk); return; }
        if (obj.continuationToken) tokens.push(obj.continuationToken);
        if (obj.continuation && obj.continuation.continuationToken) tokens.push(obj.continuation.continuationToken);
        for (const v of Object.values(obj)) walk(v);
    }
    walk(data);
    return tokens;
}

// Ek continuation batch fetch karo
async function ytFetchContinuationBatch(token) {
    const body = await ytHttpsPostJson("https://www.youtube.com/youtubei/v1/browse", {
        context: {
            client: {
                clientName: "WEB",
                clientVersion: "2.20240715.00.00"
            }
        },
        continuation: token
    });
    return ytParseYouTubeJson(body);
}

// Channel tab scrape karein continuation ke saath (zyada videos)
async function ytScrapeChannelTab(tabPath, parseFn, maxVideos = 150) {
    const collected = [];
    const seenIds = new Set();
    let continuationTokens = [];

    try {
        const axios = require("axios");
        const headers = {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9"
        };
        const htmlRes = await axios.get(`https://www.youtube.com/${YOUTUBE_CHANNELS.omar.handle}/${tabPath}?hl=en&gl=US`, { headers, timeout: 25000 });
        const data = extractYtInitialData(htmlRes.data);
        const batch = parseFn(data);
        for (const v of batch) {
            if (!seenIds.has(v.id)) {
                seenIds.add(v.id);
                collected.push(v);
            }
        }
        continuationTokens = ytExtractContinuations(data);
    } catch (e) {
        console.error(`YouTube scrape ${tabPath} initial error:`, e.message);
        return collected;
    }

    let attempts = 0;
    while (continuationTokens.length > 0 && collected.length < maxVideos && attempts < 20) {
        const token = continuationTokens.shift();
        attempts++;
        try {
            const moreData = await ytFetchContinuationBatch(token);
            if (!moreData) break;
            const batch = parseFn(moreData);
            let added = 0;
            for (const v of batch) {
                if (!seenIds.has(v.id)) {
                    seenIds.add(v.id);
                    collected.push(v);
                    added++;
                }
            }
            if (added === 0) break;
            continuationTokens.push(...ytExtractContinuations(moreData));
        } catch (e) {
            console.error(`YouTube continuation error:`, e.message);
            break;
        }
    }

    return collected;
}

router.get("/youtube-channel-videos", async (req, res) => {
    const creator = String(req.query.creator || "omar").toLowerCase();
    const type = String(req.query.type || "all").toLowerCase(); // "all", "videos", "shorts"
    const channel = YOUTUBE_CHANNELS[creator];
    if (!channel) {
        return res.json({ success: true, videos: [], total: 0, source: "no-channel" });
    }

    // 1) memory cache (alag-alag type ke liye)
    const now = Date.now();
    const cacheKey = type;
    if (
        youtubeChannelMem.data &&
        youtubeChannelMem.data.byType &&
        youtubeChannelMem.data.byType[cacheKey] &&
        now - youtubeChannelMem.at < YOUTUBE_CHANNEL_TTL_MS
    ) {
        return res.json(youtubeChannelMem.data.byType[cacheKey]);
    }
    // 2) file cache
    const cached = readYoutubeChannelCache();
    if (cached && now - new Date(cached.updatedAt).getTime() < YOUTUBE_CHANNEL_TTL_MS) {
        youtubeChannelMem = { at: now, data: cached };
        if (cached.byType && cached.byType[cacheKey]) return res.json(cached.byType[cacheKey]);
        return res.json(cached);
    }

    // 3) live scrape — type ke hisaab se tab chuno
    let regular = [];
    let shorts = [];
    try {
        if (type === "all" || type === "videos") {
            regular = await ytScrapeChannelTab("videos", parseRegularVideos, 150);
        }
        if (type === "all" || type === "shorts") {
            shorts = await ytScrapeChannelTab("shorts", parseShortVideos, 150);
        }
    } catch (scrapeErr) {
        console.error("[yt-channel] scrape error:", scrapeErr.message);
    }

    const seen = new Set();
    const merged = [];
    for (const v of [...regular, ...shorts]) {
        if (seen.has(v.id)) continue;
        seen.add(v.id);
        merged.push({
            id: v.id,
            title: v.title || "YouTube Video",
            thumbnail: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
            viewsText: v.viewsText || "",
            publishedText: v.publishedText || "",
            duration: v.duration || "",
            isShort: v.isShort,
            url: `https://www.youtube.com/watch?v=${v.id}`
        });
    }

    // Agar type=videos maanga hai toh shorts nikaal do (safety net)
    const finalVideos = type === "videos" ? merged.filter(v => !v.isShort) : merged;

    if (merged.length === 0) {
        return res.json({ success: true, videos: [], total: 0, source: "scrape-empty" });
    }

    const byType = {};
    if (type === "all" || type === "videos") {
        byType.videos = {
            success: true,
            channel: channel.label,
            type: "videos",
            total: regular.length,
            videos: regular
        };
    }
    if (type === "all" || type === "shorts") {
        byType.shorts = {
            success: true,
            channel: channel.label,
            type: "shorts",
            total: shorts.length,
            videos: shorts
        };
    }

    const payload = type === "all"
        ? { success: true, channel: channel.label, total: merged.length, videos: merged, byType, updatedAt: new Date().toISOString() }
        : { success: true, channel: channel.label, type, total: finalVideos.length, videos: finalVideos, source: "channel-scrape", updatedAt: new Date().toISOString() };

    writeYoutubeChannelCache({ ...payload, byType });
    youtubeChannelMem = { at: now, data: { ...payload, byType } };
    console.log(`[yt-channel] ${channel.handle}: regular=${regular.length} shorts=${shorts.length} total=${merged.length} (type=${type})`);
    return res.json(payload);
});

// Map a Mongoose Video document to the shape the frontend expects
function mapVideoDoc(doc) {
    return {
        id: doc.videoId || doc.tiktok_id || "",
        title: doc.title || "",
        description: doc.description || "",
        thumbnail: doc.thumbnail || "",
        views: doc.views || 0,
        likes: doc.likes || 0,
        comments: doc.comments || 0,
        shares: doc.shares || 0,
        saves: doc.saves || 0,
        duration: doc.duration || 0,
        username: doc.username || "",
        creator: doc.creator || "",
        video_url: doc.webVideoUrl || "",
        playUrl: doc.playUrl || "",
        createTime: doc.createTime || null,
        hashtags: doc.hashtags || [],
        platform: doc.platform || "tiktok",
        isShort: doc.isShort || false
    };
}

// =======================
// GET /tiktok-data
// Homepage follower + like counts for @omari.to — LIVE FIRST:
//   1) live TikTok scrape / mirror (60s cache, no token needed)
//   2) old cache-file flow (cron/Apify) as fallback
// Every source is real — never returns invented numbers.
// =======================

router.get("/tiktok-data", async (req, res) => {
    try {
        // ---- 1) LIVE: direct scrape → mirror → cache file (inside service) ----
        const live = await getLiveStats();
        if (live && live.followers && live.likes) {
            let totalViews = live.views || 0;
            if (dbReady()) {
                try {
                    const viewStats = await Video.aggregate([
                        { $match: { webVideoUrl: handleRegex("omari.to"), isActive: true } },
                        { $group: { _id: null, totalViews: { $sum: "$views" } } }
                    ]);
                    totalViews = (viewStats[0] && viewStats[0].totalViews) || totalViews;
                } catch (_) { /* DB views are optional — keep live totals */ }
            }

            return res.json({
                followers: live.followers,
                likes: live.likes,
                views: totalViews,
                updatedAt: live.updatedAt,
                source: live.source,
                live: live.live === true,
                fetchedAt: live.fetchedAt
            });
        }

        // ---- 2) FALLBACK: old cache-file flow (cron/Apify) ----
        // Always read fresh from cache file to get latest refreshed values
        const fileCache = readAccountStatsCache();
        if (fileCache) {
            tiktokProfileCache = fileCache;
        }

        // If no valid data ever fetched, return updating state
        if (!tiktokProfileCache.followers || !tiktokProfileCache.likes) {
            return res.json({
                followers: 0,
                likes: 0,
                views: 0,
                updating: true
            });
        }

        // Return cached stats (refreshed by cron job via scripts/refreshAccountStats.js)
        let totalViews = 0;
        if (dbReady()) {
            const viewStats = await Video.aggregate([
                { $match: { webVideoUrl: handleRegex("omari.to"), isActive: true } },
                { $group: { _id: null, totalViews: { $sum: "$views" } } }
            ]);
            totalViews = (viewStats[0] && viewStats[0].totalViews) || 0;
        }

        res.json({
            followers: tiktokProfileCache.followers,
            likes: tiktokProfileCache.likes,
            views: totalViews,
            updatedAt: tiktokProfileCache.updatedAt,
            source: tiktokProfileCache.source
        });
    } catch (err) {
        console.error("GET /tiktok-data error:", err);
        // On error, try to read from cache file
        const fileCache = readAccountStatsCache();
        if (fileCache && fileCache.followers && fileCache.likes) {
            return res.json({
                followers: fileCache.followers,
                likes: fileCache.likes,
                views: fileCache.views || 0,
                updatedAt: fileCache.updatedAt,
                source: fileCache.source
            });
        }
        // No valid data available
        res.json({
            followers: 0,
            likes: 0,
            views: 0,
            updating: true
        });
    }
});

// =======================
// POST /tiktok-data/update
// Admin endpoint to manually update @omari.to follower/like counts
// Body: { followers: <number>, likes: <number> }
// =======================
router.post("/tiktok-data/update", async (req, res) => {
    try {
        const { followers, likes } = req.body;
        
        if (followers === undefined && likes === undefined) {
            return res.status(400).json({ success: false, error: "Provide followers and/or likes" });
        }
        
        if (followers !== undefined && (isNaN(Number(followers)) || Number(followers) < 0)) {
            return res.status(400).json({ success: false, error: "followers must be a positive number" });
        }
        if (likes !== undefined && (isNaN(Number(likes)) || Number(likes) < 0)) {
            return res.status(400).json({ success: false, error: "likes must be a positive number" });
        }

        const now = Date.now();
        
        // Get current aggregated views from DB (DB down ho to 0 — hang nahi)
        let totalViews = 0;
        if (dbReady()) {
            const stats = await Video.aggregate([
                { $match: { webVideoUrl: handleRegex("omari.to"), isActive: true } },
                { $group: { _id: null, totalViews: { $sum: "$views" } } }
            ]);
            totalViews = (stats[0] && stats[0].totalViews) || 0;
        }

        // Update cache
        tiktokProfileCache = {
            followers: followers !== undefined ? Number(followers) : tiktokProfileCache.followers,
            likes: likes !== undefined ? Number(likes) : tiktokProfileCache.likes,
            views: totalViews,
            updatedAt: now,
            source: "admin"
        };
        writeAccountStatsCache(tiktokProfileCache);

        console.log("[tiktok-data] Manual update:", { 
            followers: tiktokProfileCache.followers, 
            likes: tiktokProfileCache.likes,
            views: totalViews 
        });

        res.json({ 
            success: true, 
            followers: tiktokProfileCache.followers,
            likes: tiktokProfileCache.likes,
            views: totalViews,
            updatedAt: new Date(now).toISOString()
        });
    } catch (err) {
        console.error("POST /tiktok-data/update error:", err);
        res.status(500).json({ success: false, error: "Failed to update stats" });
    }
});

// =======================
// GET /omari-ranking
// Dynamic influencer rankings for the About page.
// Uses rankingService for dynamic fetching with RapidAPI fallback
// =======================
router.get("/omari-ranking", async (req, res) => {
    try {
        const result = await getRankings();
        res.json(result);
    } catch (err) {
        console.error("GET /omari-ranking error:", err);
        res.json({
            success: false,
            rankings: { asia: null, world: null, kazakhstan: null },
            lastUpdated: null
        });
    }
});

// =======================
// POST /omari-ranking/update
// Admin endpoint to update a single ranking value in the database.
// Body: { platform: "tiktok_asia"|"tiktok_world"|"tiktok_kazakhstan", rank: <number> }
// =======================
router.post("/omari-ranking/update", async (req, res) => {
    try {
        const { platform, rank } = req.body;
        const result = await updateRanking(platform, rank);
        res.json(result);
    } catch (err) {
        console.error("POST /omari-ranking/update error:", err);
        res.status(500).json({ success: false, error: err.message || "Failed to update ranking" });
    }
});

// =======================
// POST /tiktok-sync/trigger
// Manually trigger TikTok video sync (for admin/refresh button)
// =======================
router.post("/tiktok-sync/trigger", async (req, res) => {
    try {
        const { spawn } = require("child_process");
        const syncProcess = spawn("node", ["scripts/syncVideos.js"], {
            cwd: __dirname + "/..",
            stdio: "inherit"
        });
        
        syncProcess.on("close", (code) => {
            if (code === 0) {
                console.log("[Manual Sync] Completed successfully");
            } else {
                console.error("[Manual Sync] Failed with code:", code);
            }
        });
        
        res.json({ success: true, message: "Sync triggered in background" });
    } catch (err) {
        console.error("POST /tiktok-sync/trigger error:", err);
        res.status(500).json({ success: false, error: "Failed to trigger sync" });
    }
});

// =======================
// GET /api/tiktok-sync/diagnose
// Videos sync ki FULL health report ek call mein: Apify token sahi hai?
// tikwm mirror reachable? DB mein kitni videos kis creator ki? — browser
// mein khol ke dekho: http://localhost:3000/api/tiktok-sync/diagnose
// (koi secret/credential nahi deta — sirf status)
// =======================
router.get("/api/tiktok-sync/diagnose", async (req, res) => {
    const out = { apify: {}, sources: {}, db: {} };
    try {
        // (1) Apify token present + valid?
        const token = process.env.APIFY_TOKEN;
        out.apify.tokenPresent = Boolean(token);
        if (token) {
            try {
                const r = await axios.get(`https://api.apify.com/v2/users/me?token=${token}`, { timeout: 8000 });
                const me = r.data && r.data.data ? r.data.data : {};
                out.apify.valid = true;
                out.apify.user = me.username || "?";
                out.apify.plan = (me.plan && (me.plan.id || me.plan.name)) || "unknown";
            } catch (e) {
                out.apify.valid = false;
                out.apify.error = "HTTP " + (e.response ? e.response.status : "?") + " — token invalid/expired (apify.com se nayi banao)";
            }
        } else {
            out.apify.valid = false;
            out.apify.error = "APIFY_TOKEN .env mein set nahi";
        }

        // (2) tikwm mirror ab reachable hai?
        try {
            await axios.get("https://www.tikwm.com/api/user/posts", {
                params: { unique_id: "omari.to", count: 1 },
                timeout: 8000,
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36" }
            });
            out.sources.mirrorTikwm = "OK";
        } catch (e) {
            out.sources.mirrorTikwm = "HTTP " + (e.response ? e.response.status : "?") + " (Cloudflare-blocked)";
        }

        // (3) DB mein kitni REAL videos (per creator) + aakhri video date
        for (const h of ALLOWED_USERNAMES) {
            const count = await Video.countDocuments({ isActive: true, webVideoUrl: handleRegex(h) });
            const latest = await Video.findOne({ isActive: true, webVideoUrl: handleRegex(h) }).sort({ createTime: -1 }).lean();
            out.db[h] = {
                count,
                latestVideoDate: latest && latest.createTime ? new Date(latest.createTime).toISOString().slice(0, 10) : null
            };
        }

        out.ok = true;
        res.json(out);
    } catch (err) {
        out.ok = false;
        out.error = err.message;
        res.status(500).json(out);
    }
});

// =======================
// GET /omari-videos
// Paginated video list for @omari.to
// =======================
router.get("/omari-videos", async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 30));
        const skip = (page - 1) * limit;

        const query = {
            isActive: true,
            $or: [
                { platform: "tiktok" },
                { platform: { $exists: false } }
            ],
            webVideoUrl: handleRegex("omari.to")
        };

        const [docs, total] = await Promise.all([
            Video.find(query).sort({ createTime: -1 }).skip(skip).limit(limit).lean(),
            Video.countDocuments(query)
        ]);

        const videos = docs.map(mapVideoDoc);

        res.json({
            success: true,
            videos,
            page,
            limit,
            total,
            hasMore: skip + videos.length < total
        });
    } catch (err) {
        console.error("GET /omari-videos error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch videos" });
    }
});

// =======================
// GET /tiktok-thumbnail
// Proxy thumbnail image (fetch server-side and serve to client)
// TikTok CDN URLs are signed, IP-bound, and expire - redirecting doesn't work reliably
// Uses thumbnailService fallback chain: tikwm API -> oEmbed -> page scrape -> stored URL
// =======================
router.get("/tiktok-thumbnail", async (req, res) => {
    try {
        const id = String(req.query.id || "").trim();
        if (!id) return res.status(400).send("Missing id");

        const doc = await Video.findOne({
            $or: [{ videoId: id }, { tiktok_id: id }],
            isActive: true,
            $and: [
                { $or: [ { platform: "tiktok" }, { platform: { $exists: false } } ] }
            ]
        }).lean();

        if (!doc) {
            // Return a 1x1 transparent PNG rather than a broken image icon
            return res.redirect("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIABQABNjN9GQAAAAlwSFlzAAAWJQAAFiUBSVIk8AAAABl0RVh0U29mdHdhcmUAcGFpbnQubmV0IDQuMC4xMkMEa+kAAAANSURBVBhXY2BgYPgPAAEEAQB9IGQNAAAAAElFTkSuQmCC");
        }

        const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
        const axios = require("axios");

        // Build list of thumbnail URLs to try (in order of preference)
        const urlsToTry = [];

        // 1. Try fresh thumbnail from tikwm API first (most reliable)
        if (doc.webVideoUrl) {
            try {
                console.log("[tiktok-thumbnail] Fetching fresh thumbnail via tikwm for:", doc.videoId);
                const { data } = await axios.get("https://www.tikwm.com/api/", {
                    params: { url: doc.webVideoUrl },
                    headers: { "User-Agent": BROWSER_UA },
                    timeout: 10000
                });
                if (data && data.code === 0 && data.data) {
                    // Prefer origin_cover (full quality), then cover
                    if (data.data.origin_cover) urlsToTry.push(data.data.origin_cover);
                    if (data.data.cover) urlsToTry.push(data.data.cover);
                    if (data.data.ai_dynamic_cover) urlsToTry.push(data.data.ai_dynamic_cover);
                }
            } catch (e) {
                console.log("[tiktok-thumbnail] tikwm API failed:", e.message);
            }
        }

        // 2. Try oEmbed
        if (doc.webVideoUrl) {
            try {
                const { data } = await axios.get("https://www.tiktok.com/oembed", {
                    params: { url: doc.webVideoUrl },
                    headers: { "User-Agent": BROWSER_UA },
                    timeout: 10000
                });
                if (data && data.thumbnail_url) urlsToTry.push(data.thumbnail_url);
            } catch (e) {
                console.log("[tiktok-thumbnail] oEmbed failed:", e.message);
            }
        }

        // 3. Try stored thumbnail URL (may be expired but worth trying)
        if (doc.thumbnail) urlsToTry.push(doc.thumbnail);

        // Try each URL, proxy the first one that works
        for (const url of urlsToTry) {
            try {
                console.log("[tiktok-thumbnail] Trying:", url.substring(0, 80));
                const response = await axios.get(url, {
                    responseType: "stream",
                    headers: {
                        "User-Agent": BROWSER_UA,
                        "Referer": "https://www.tiktok.com/",
                        "Origin": "https://www.tiktok.com"
                    },
                    timeout: 15000,
                    maxContentLength: 5 * 1024 * 1024, // 5MB max
                    maxBodyLength: 5 * 1024 * 1024
                });

                // Success - proxy the image
                res.set({
                    "Content-Type": response.headers["content-type"] || "image/webp",
                    "Content-Length": response.headers["content-length"],
                    "Cache-Control": "public, max-age=86400", // Cache for 24 hours
                    "Access-Control-Allow-Origin": "*"
                });

                response.data.pipe(res);
                
                response.data.on("error", (err) => {
                    console.error("[tiktok-thumbnail] Stream error:", err.message);
                    if (!res.headersSent) res.status(500).end();
                });

                // Update stored thumbnail in background (non-blocking)
                if (url !== doc.thumbnail) {
                    Video.updateOne(
                        { videoId: doc.videoId },
                        { $set: { thumbnail: url } }
                    ).catch(() => { });
                }

                return; // Success, exit the function

            } catch (e) {
                console.log("[tiktok-thumbnail] Failed:", url.substring(0, 80), "-", e.message);
                // Try next URL
            }
        }

        // All URLs failed - return transparent pixel
        console.log("[tiktok-thumbnail] All sources failed for:", doc.videoId);
        res.redirect("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIABQABNjN9GQAAAAlwSFlzAAAWJQAAFiUBSVIk8AAAABl0RVh0U29mdHdhcmUAcGFpbnQubmV0IDQuMC4xMkMEa+kAAAANSURBVBhXY2BgYPgPAAEEAQB9IGQNAAAAAElFTkSuQmCC");

    } catch (err) {
        console.error("GET /tiktok-thumbnail error:", err);
        res.status(500).send("Thumbnail error");
    }
});

// =======================
// GET /youtube-thumbnail
// Proxy YouTube thumbnail image (fetch server-side to bypass hotlink blocking)
// =======================
router.get("/youtube-thumbnail", async (req, res) => {
    try {
        const id = String(req.query.id || "").trim();
        if (!id) return res.status(400).send("Missing id");

        const axios = require("axios");
        const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

        // Try hqdefault first, then mqdefault, then default
        const thumbnailUrls = [
            `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
            `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
            `https://i.ytimg.com/vi/${id}/default.jpg`
        ];

        let success = false;
        for (const thumbUrl of thumbnailUrls) {
            try {
                const response = await axios.get(thumbUrl, {
                    responseType: "stream",
                    headers: {
                        "User-Agent": BROWSER_UA,
                        "Referer": "https://www.youtube.com/",
                        "Origin": "https://www.youtube.com"
                    },
                    timeout: 15000,
                    maxContentLength: 5 * 1024 * 1024,
                    maxBodyLength: 5 * 1024 * 1024
                });

                res.set({
                    "Content-Type": response.headers["content-type"] || "image/jpeg",
                    "Cache-Control": "public, max-age=86400",
                    "Access-Control-Allow-Origin": "*"
                });
                response.data.pipe(res);
                success = true;
                break;
            } catch (e) {
                console.log("[youtube-thumbnail] Failed:", thumbUrl, "-", e.message);
            }
        }

        if (!success) {
            return res.redirect("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQI12NgAAIABQABNjN9GQAAAAlwSFlzAAAWJQAAFiUBSVIk8AAAABl0RVh0U29mdHdhcmUAcGFpbnQubmV0IDQuMC4xMkMEa+kAAAANSURBVBhXY2BgYPgPAAEEAQB9IGQNAAAAAElFTkSuQmCC");
        }
    } catch (err) {
        console.error("GET /youtube-thumbnail error:", err.message);
        res.status(500).send("YouTube thumbnail error");
    }
});

// =======================
// GET /tiktok-upnext
// Up Next recommendations (mixed allowed creators, $sample)
// =======================
router.get("/tiktok-upnext", async (req, res) => {
    try {
        const limit      = Math.min(20, Math.max(1, parseInt(req.query.limit) || 8));
        const exclude    = String(req.query.exclude    || "").trim();
        const playlistId = String(req.query.playlistId || "").trim();

        // Build the allowlist pipeline: match ANY of the allowed accounts
        // Include legacy records without platform field
        // USER FIX: duration>0 / photomode filters hata diye — upnext mein bhi
        // har video dikhni chahiye, koi gayab nahi.
        const baseMatchStage = {
            isActive: true,
            $and: [
                { $or: [ { platform: "tiktok" }, { platform: { $exists: false } } ] },
                { $or: ALLOWED_USERNAMES.map(u => ({ webVideoUrl: handleRegex(u) })) }
            ]
        };

        const matchStage = { ...baseMatchStage };

        // Exclude the currently playing video
        if (exclude) {
            matchStage.$and = [
                ...matchStage.$and,
                { videoId:    { $ne: exclude } },
                { tiktok_id:  { $ne: exclude } }
            ];
        }

        const pipeline = [{ $match: matchStage }];

        if (playlistId && OFFICIAL_PLAYLIST_IDS && OFFICIAL_PLAYLIST_IDS[playlistId]) {
            // Prefer videos from the same playlist first, then fill with others.
            // Use a two-query approach: same-playlist videos first, then random fill.
            const playlistMatchStage = { ...baseMatchStage, playlistIds: playlistId };
            
            const samePlaylist = await Video.aggregate([
                { $match: playlistMatchStage },
                { $sample: { size: limit } }
            ]);
            
            if (samePlaylist.length >= limit) {
                return res.json({ success: true, videos: samePlaylist.map(mapVideoDoc) });
            }
            
            // Fill remaining slots with other allowed videos
            const excludeIds = samePlaylist.map(v => v.videoId);
            const otherMatch = {
                ...baseMatchStage,
                videoId: { $nin: excludeIds },
                playlistIds: { $ne: playlistId }
            };
            const remaining = await Video.aggregate([
                { $match: otherMatch },
                { $sample: { size: limit - samePlaylist.length } }
            ]);
            
            const docs = [...samePlaylist, ...remaining];
            return res.json({ success: true, videos: docs.map(mapVideoDoc) });
        } else {
            // Random sample when no playlist context
            pipeline.push({ $sample: { size: limit } });
        }

        pipeline.push({ $limit: limit });

        const docs   = await Video.aggregate(pipeline);
        const videos = docs.map(mapVideoDoc);

        res.json({ success: true, videos });
    } catch (err) {
        console.error("GET /tiktok-upnext error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch recommendations" });
    }
});

// =======================
// GET /tiktok-playlists
// Returns the official playlist definitions with current DB counts
// =======================
router.get("/tiktok-playlists", async (req, res) => {
    try {
        const playlists = [
            { id: "7433667529204828933", name: "OMARITO.WOW" },
            { id: "7433396735386405638", name: "OMARITO.WORLD" },
            { id: "7433392358749653766", name: "OMARITO.CHEF" }
        ];
        const withCounts = await Promise.all(playlists.map(async p => ({
            ...p,
            count: await Video.countDocuments({ playlistIds: p.id, isActive: true, platform: "tiktok" })
        })));
        res.json({ success: true, playlists: withCounts });
    } catch (err) {
        console.error("GET /tiktok-playlists error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch playlists" });
    }
});

// =======================
// GET /tiktok-video
// Single video lookup by id (allowlist enforced)
// Returns fresh thumbnail via thumbnailService fallback chain
// =======================
router.get("/tiktok-video", async (req, res) => {
    try {
        const id = String(req.query.id || "").trim();
        if (!id) return res.json({ success: false, error: "Missing id" });

        const doc = await Video.findOne({
            $or: [
                { videoId: id },
                { tiktok_id: id }
            ],
            isActive: true,
            $and: [
                { $or: [ { platform: "tiktok" }, { platform: { $exists: false } } ] }
            ]
        }).lean();

        if (!doc) {
            return res.json({ success: false, error: "Video not found" });
        }

        // Verify the video belongs to an allowed account
        const isAllowed = ALLOWED_USERNAMES.some(u => handleRegex(u).test(doc.webVideoUrl || ""));
        if (!isAllowed) {
            return res.json({ success: false, error: "Video not from allowed account" });
        }

        const videoData = mapVideoDoc(doc);

        // Ensure thumbnail is fresh (same logic as /tiktok-thumbnail)
        const thumb = videoData.thumbnail || "";
        if (doc.webVideoUrl && !isUsable(thumb)) {
            try {
                const freshThumb = await fetchFreshThumbnail(doc.webVideoUrl);
                if (freshThumb) {
                    videoData.thumbnail = freshThumb;
                    // Update stored thumbnail for next time
                    Video.updateOne(
                        { videoId: doc.videoId },
                        { $set: { thumbnail: freshThumb } }
                    ).catch(() => { });
                }
            } catch (e) {
                console.error("[tiktok-video] Thumbnail refresh failed:", e.message);
            }
        }

        res.json({ success: true, video: videoData });
    } catch (err) {
        console.error("GET /tiktok-video error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch video" });
    }
});

// =======================
// GET /tiktok-play
// Resolve a currently-valid play URL for a video
// Uses thumbnailService for robust fallback: stored URL -> tikwm -> page scrape
// =======================
router.get("/tiktok-play", async (req, res) => {
    try {
        const id = String(req.query.id || "").trim();
        if (!id) return res.json({ success: false, error: "Missing id" });

        const doc = await Video.findOne({
            $or: [
                { videoId: id },
                { tiktok_id: id }
            ],
            isActive: true,
            $and: [
                { $or: [ { platform: "tiktok" }, { platform: { $exists: false } } ] }
            ]
        }).lean();

        if (!doc) {
            return res.json({ success: false, error: "Video not found" });
        }

        // Verify allowlist
        const isAllowed = ALLOWED_USERNAMES.some(u => handleRegex(u).test(doc.webVideoUrl || ""));
        if (!isAllowed) {
            return res.json({ success: false, error: "Not allowed" });
        }

        // Always try to get a fresh playable URL from the resolver (tikwm.com)
        // TikTok CDN URLs are signed, IP-bound, and can return 503/403 even before timestamp expiry.
        // The resolver (tikwm.com) returns a fresh working CDN URL on each request.
        let url = null;
        if (doc.webVideoUrl) {
            try {
                const { fetchFreshPlayUrl } = require("../services/thumbnailService");
                url = await fetchFreshPlayUrl(doc.webVideoUrl);
                if (url) {
                    // Cache the fresh play URL
                    Video.updateOne(
                        { videoId: doc.videoId },
                        { $set: { playUrl: url } }
                    ).catch(() => { });
                }
            } catch (e) {
                console.error("Play URL resolve failed:", e.message);
            }
        }

        // Fallback to stored playUrl only if resolver fails and stored URL appears usable
        if (!url && doc.playUrl && isStreamUsable(doc.playUrl)) {
            url = doc.playUrl;
        }

        res.json({
            success: true,
            playUrl: url || null,
            watchUrl: doc.webVideoUrl
        });
    } catch (err) {
        console.error("GET /tiktok-play error:", err);
        res.status(500).json({ success: false, error: "Failed to resolve play URL" });
    }
});

// =======================
// GET /tiktok-video-proxy
// Proxy TikTok video stream with required headers (Referer, Origin)
// TikTok CDN requires these headers, which browser <video> element cannot send
// =======================
router.get("/tiktok-video-proxy", async (req, res) => {
    try {
        const id = String(req.query.id || "").trim();
        if (!id) return res.status(400).json({ success: false, error: "Missing id" });

        const doc = await Video.findOne({
            $or: [
                { videoId: id },
                { tiktok_id: id }
            ],
            isActive: true,
            $and: [
                { $or: [ { platform: "tiktok" }, { platform: { $exists: false } } ] }
            ]
        }).lean();

        if (!doc) {
            return res.status(404).json({ success: false, error: "Video not found" });
        }

        // Verify allowlist
        const isAllowed = ALLOWED_USERNAMES.some(u => handleRegex(u).test(doc.webVideoUrl || ""));
        if (!isAllowed) {
            return res.status(403).json({ success: false, error: "Not allowed" });
        }

        // Get fresh play URL
        let url = null;
        if (doc.webVideoUrl) {
            try {
                const { fetchFreshPlayUrl } = require("../services/thumbnailService");
                url = await fetchFreshPlayUrl(doc.webVideoUrl);
            } catch (e) {
                console.error("Play URL resolve failed:", e.message);
            }
        }
        if (!url && doc.playUrl && isStreamUsable(doc.playUrl)) {
            url = doc.playUrl;
        }
        if (!url) {
            return res.status(404).json({ success: false, error: "No playable stream found" });
        }

        // Proxy the video with required headers
        const axios = require("axios");
        const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
        
        const videoRes = await axios.get(url, {
            responseType: "stream",
            headers: {
                "User-Agent": BROWSER_UA,
                "Referer": "https://www.tiktok.com/",
                "Origin": "https://www.tiktok.com"
            },
            timeout: 30000,
            maxContentLength: Infinity,
            maxBodyLength: Infinity
        });

        // Forward relevant headers
        res.set({
            "Content-Type": videoRes.headers["content-type"] || "video/mp4",
            "Content-Length": videoRes.headers["content-length"],
            "Accept-Ranges": videoRes.headers["accept-ranges"] || "bytes",
            "Cache-Control": "public, max-age=3600",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
            "Access-Control-Allow-Headers": "Range"
        });

        // Handle range requests for video seeking
        const range = req.headers.range;
        if (range && videoRes.headers["accept-ranges"] === "bytes") {
            res.set("Content-Range", videoRes.headers["content-range"] || range);
            res.status(206);
        }

        videoRes.data.pipe(res);
        
        videoRes.data.on("error", (err) => {
            console.error("[tiktok-video-proxy] Stream error:", err.message);
            if (!res.headersSent) {
                res.status(500).end();
            }
        });

    } catch (err) {
        console.error("GET /tiktok-video-proxy error:", err);
        if (!res.headersSent) {
            res.status(500).json({ success: false, error: "Failed to proxy video" });
        }
    }
});

// =======================
// GET /tiktok-grid-videos
// Video grid with creator + optional playlist filtering.
// Playlist filtering uses the official numeric playlist ID stored in
// the playlistIds array — NOT keyword matching on title/hashtags.
// =======================

router.get("/tiktok-grid-videos", async (req, res) => {
    try {
        const username = String(req.query.username || "").replace(/^@/, "").toLowerCase().trim();

        // Accept either a numeric playlist ID (?playlistId=…) OR a legacy
        // name string (?playlist=Omarito.World).  Numeric ID takes priority.
        let playlistId = String(req.query.playlistId || "").trim();
        if (!playlistId) {
            const playlistName = String(req.query.playlist || "").trim();
            playlistId = PLAYLIST_NAME_TO_ID[playlistName] || "";
        }

        const page  = Math.max(1, parseInt(req.query.page)  || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 100));
        const skip  = (page - 1) * limit;

        // Reject unknown usernames at the API level
        if (!ALLOWED_USERNAMES.includes(username)) {
            return res.json({ success: true, videos: [], total: 0, hasMore: false });
        }

        // Base query: allowlist enforced via webVideoUrl
        // NOTE: yahan pehle DO $or keys likhi thin — JS object mein doosri
        // $or pehli ko overwrite kar deti thi aur platform filter kho jata
        // tha. Ab dono filters $and ke andar sahi tarah nest kiye gaye hain.
        // USER FIX: duration>0 aur photomode filters HATA diye — ye server-side
        // videos ko grid se gayab kar dete the (duration=0 wali sari videos).
        // Ab har synced video frontend tak pahunchti hai (sab dikhana hai).
        const baseQuery = {
            isActive: true,
            webVideoUrl: handleRegex(username),
            $and: [
                // platform: "tiktok" OR platform doesn't exist (backward compat)
                { $or: [
                    { platform: "tiktok" },
                    { platform: { $exists: false } }
                ]}
            ]
        };

        let videos = [];
        let total  = 0;

        if (playlistId) {
            // ── Playlist mode: filter by official playlist ID stored in DB ──
            // Only @omari.to has playlists
            if (username !== "omari.to" || !OFFICIAL_PLAYLIST_IDS[playlistId]) {
                return res.json({ success: true, videos: [], total: 0, hasMore: false,
                    playlistId, playlistName: "" });
            }

            const playlistQuery = { ...baseQuery, playlistIds: playlistId };
            const [docs, cnt] = await Promise.all([
                Video.find(playlistQuery).sort({ createTime: -1 }).skip(skip).limit(limit).lean(),
                Video.countDocuments(playlistQuery)
            ]);
            videos = docs.map(mapVideoDoc);
            total  = cnt;

            return res.json({
                success: true,
                videos,
                playlistId,
                playlistName: OFFICIAL_PLAYLIST_IDS[playlistId] || "",
                page, limit, total,
                hasMore: skip + videos.length < total
            });
        }

        // ── All-creator mode (no playlist) ──
        const [docs, cnt] = await Promise.all([
            Video.find(baseQuery).sort({ createTime: -1 }).skip(skip).limit(limit).lean(),
            Video.countDocuments(baseQuery)
        ]);
        videos = docs.map(mapVideoDoc);
        total  = cnt;

        res.json({
            success: true,
            videos,
            playlistId: null,
            playlistName: null,
            page, limit, total,
            hasMore: skip + videos.length < total
        });
    } catch (err) {
        console.error("GET /tiktok-grid-videos error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch videos" });
    }
});

// =======================
// GET /tiktok-all-videos
// Fetch TikTok videos from ALL allowed creators combined (for "All" view)
// =======================
router.get("/tiktok-all-videos", async (req, res) => {
    try {
        const page  = Math.max(1, parseInt(req.query.page)  || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 100));
        const skip  = (page - 1) * limit;

        // Build query matching ANY allowed creator
        // Match platform: "tiktok" OR platform doesn't exist (backward compat)
        // USER FIX: duration>0 / photomode filters hata diye — sab videos dikhein.
        const matchStage = {
            isActive: true,
            $and: [
                { $or: [ { platform: "tiktok" }, { platform: { $exists: false } } ] },
                { $or: ALLOWED_USERNAMES.map(u => ({ webVideoUrl: handleRegex(u) })) }
            ]
        };

        const [docs, total] = await Promise.all([
            Video.find(matchStage).sort({ createTime: -1 }).skip(skip).limit(limit).lean(),
            Video.countDocuments(matchStage)
        ]);

        const videos = docs.map(mapVideoDoc);

        res.json({
            success: true,
            videos,
            page, limit, total,
            hasMore: skip + videos.length < total
        });
    } catch (err) {
        console.error("GET /tiktok-all-videos error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch videos" });
    }
});

// =======================
// GET /youtube-videos
// Fetch YouTube videos (regular and Shorts) with platform filtering
// =======================
router.get("/youtube-videos", async (req, res) => {
    try {
        const page  = Math.max(1, parseInt(req.query.page)  || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 100));
        const skip  = (page - 1) * limit;
        const type  = String(req.query.type || "").toLowerCase(); // "all", "videos", "shorts"

        const matchStage = {
            isActive: true,
            platform: "youtube",
            // CREATOR ALLOWLIST — sirf Omarito / Dylan / Sufiya ki YouTube videos
            // return hongi. Random channels ki videos kabhi response mein nahi jayengi.
            ...youtubeCreatorMatchStage()
        };

        if (type === "videos") {
            matchStage.isShort = { $ne: true };
        } else if (type === "shorts") {
            matchStage.isShort = true;
        }

        const [docs, total] = await Promise.all([
            Video.find(matchStage).sort({ createTime: -1 }).skip(skip).limit(limit).lean(),
            Video.countDocuments(matchStage)
        ]);

        const videos = docs.map(mapVideoDoc);

        res.json({
            success: true,
            videos,
            page, limit, total,
            hasMore: skip + videos.length < total
        });
    } catch (err) {
        console.error("GET /youtube-videos error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch YouTube videos" });
    }
});

// =======================
// GET /youtube-video-details
// SERVER-SIDE proxy for the YouTube Data API "videos.list" call.
// SECURITY: YouTube API key sirf backend ke paas rehti hai (.env YOUTUBE_API_KEY).
// Frontend kabhi key nahi dekhta — pehle videos.html mein key hardcoded thi
// jo public ho chuki thi; ab frontend is endpoint ko call karta hai.
// Query: ?ids=id1,id2,... (max 50 per YouTube API limit)
// Response: YouTube API ka { items: [...] } shape hi pass-through hota hai
// taake frontend ka existing rendering code bilkul na badalna pare.
// =======================
router.get("/youtube-video-details", async (req, res) => {
    try {
        const idsRaw = String(req.query.ids || "").trim();
        if (!idsRaw) return res.status(400).json({ success: false, error: "Missing ids" });

        // Sirf valid YouTube video IDs allow karo (11-char safe charset),
        // comma-separated, max 50 — injection/abuse se bachao.
        const ids = idsRaw
            .split(",")
            .map(s => s.trim())
            .filter(s => /^[A-Za-z0-9_-]{6,20}$/.test(s))
            .slice(0, 50);

        if (ids.length === 0) {
            return res.status(400).json({ success: false, error: "No valid video ids" });
        }

        const key = process.env.YOUTUBE_API_KEY;
        if (!key) {
            console.error("[youtube-video-details] YOUTUBE_API_KEY not set in .env");
            // 503 -> frontend apne existing manual-fallback par chala jayega
            return res.status(503).json({ success: false, error: "YOUTUBE_API_KEY not configured" });
        }

        const axios = require("axios");
        const ytRes = await axios.get(
            "https://www.googleapis.com/youtube/v3/videos",
            {
                params: {
                    part: "snippet,contentDetails,statistics",
                    id: ids.join(","),
                    key
                },
                timeout: 12000
            }
        );

        // Pass-through: { items: [...] } — same shape jo pehle frontend
        // directly YouTube API se leta tha.
        res.json(ytRes.data || { items: [] });
    } catch (err) {
        console.error("GET /youtube-video-details error:", err.message);
        // YouTube ghalat key/quota par 4xx deta hai — frontend fallback chalega
        res.status(err.response && err.response.status ? err.response.status : 500).json({
            success: false,
            error: "Failed to fetch YouTube video details"
        });
    }
});

// =======================
// GET /youtube-video
// Single YouTube video lookup by id
// =======================
router.get("/youtube-video", async (req, res) => {
    try {
        const id = String(req.query.id || "").trim();
        if (!id) return res.json({ success: false, error: "Missing id" });

        const doc = await Video.findOne({
            videoId: id,
            platform: "youtube",
            isActive: true
        }).lean();

        if (!doc) {
            return res.json({ success: false, error: "Video not found" });
        }

        const videoData = mapVideoDoc(doc);
        res.json({ success: true, video: videoData });
    } catch (err) {
        console.error("GET /youtube-video error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch video" });
    }
});

// =======================
// GET /notifications
// Returns recent video updates for the notification panel
// =======================
router.get("/notifications", async (req, res) => {
    try {
        const limit = Math.min(20, Math.max(1, parseInt(req.query.limit) || 10));
        
        // Build the allowlist pipeline: match ANY of the allowed accounts for TikTok
        // Also include YouTube videos
        const tiktokMatch = {
            isActive: true,
            platform: "tiktok",
            $or: ALLOWED_USERNAMES.map(u => ({ webVideoUrl: handleRegex(u) }))
        };
        
        const youtubeMatch = {
            isActive: true,
            platform: "youtube",
            // CREATOR ALLOWLIST — notifications mein bhi sirf allowed creators
            ...youtubeCreatorMatchStage()
        };
        
        // Fetch both TikTok and YouTube videos, sorted by createTime
        const [tiktokDocs, youtubeDocs] = await Promise.all([
            Video.find(tiktokMatch).sort({ createTime: -1 }).limit(limit).lean(),
            Video.find(youtubeMatch).sort({ createTime: -1 }).limit(limit).lean()
        ]);
        
        // Combine and sort by createTime descending
        const allDocs = [...tiktokDocs, ...youtubeDocs]
            .sort((a, b) => new Date(b.createTime) - new Date(a.createTime))
            .slice(0, limit);
        
        const notifications = allDocs.map(doc => ({
            videoId: doc.videoId || doc.tiktok_id,
            creator: doc.creator,
            username: doc.username,
            title: doc.title || doc.description || '',
            thumbnail: doc.thumbnail,
            createTime: doc.createTime,
            platform: doc.platform || 'tiktok',
            creatorAvatar: doc.avatar
        }));
        
        res.json({ success: true, notifications });
    } catch (err) {
        console.error("GET /notifications error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch notifications" });
    }
});

// =======================
// GET /latest-videos
// Returns latest 10 OFFICIAL OMARI videos (TikTok @omari.to ONLY) for About page
// =======================
router.get("/latest-videos", async (req, res) => {
    try {
        const limit = Math.min(10, Math.max(1, parseInt(req.query.limit) || 10));
        
        // Only fetch from official Omari.to TikTok account - NO YouTube, NO other creators
        // Match platform: "tiktok" OR platform doesn't exist (backward compat)
        const tiktokMatch = {
            isActive: true,
            $or: [
                { platform: "tiktok" },
                { platform: { $exists: false } }
            ],
            webVideoUrl: handleRegex("omari.to")
        };
        
        const tiktokDocs = await Video.find(tiktokMatch).sort({ createTime: -1 }).limit(limit).lean();
        
        const videos = tiktokDocs.map(mapVideoDoc);
        
        res.json({ success: true, videos });
    } catch (err) {
        console.error("GET /latest-videos error:", err);
        res.status(500).json({ success: false, error: "Failed to fetch latest videos" });
    }
});

module.exports = router;
