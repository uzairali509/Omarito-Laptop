require("dotenv").config();

const mongoose = require("mongoose");
const axios = require("axios");
const Video = require("../models/Video");

// Same allowlist as routes/socialRoutes.js — the REAL account is the
// @handle inside webVideoUrl, never the stored creator/username fields.
const ALLOWED_USERNAMES = ["omari.to", "dilandyalieva", "hello.safia"];

const APIFY_TOKEN = process.env.APIFY_TOKEN;
const TIKTOK_SCRAPER_ACTOR_ID = "GdWCkxBtKWOsKjdch"; // Apify TikTok Scraper actor ID

// Apify token STARTUP VALIDATION — sync shuru hone se hi pata chale ke
// token sahi hai ya nahi. Ghalat/expired token par Apify ke dono modes
// (search + profile) khaali aate the aur console mein wajah clear nahi
// hoti thi — ab seedha message milega ke kya karna hai.
async function validateApifyToken() {
    if (!APIFY_TOKEN) {
        console.log("[Apify] ⚠️ APIFY_TOKEN .env mein set NAHI hai — Apify sources skip honge (sirf mirror/direct fallback chalenge).");
        return false;
    }
    try {
        const res = await axios.get(`https://api.apify.com/v2/users/me?token=${APIFY_TOKEN}`, { timeout: 10000 });
        const me = res.data && res.data.data ? res.data.data : {};
        const plan = (me.plan && (me.plan.id || me.plan.name)) || "unknown";
        console.log(`[Apify] ✅ Token SAHI hai — user: ${me.username || "?"} | plan: ${plan}`);
        return true;
    } catch (err) {
        const status = err.response ? err.response.status : "";
        console.log(`[Apify] ❌ APIFY_TOKEN INVALID ya EXPIRED (HTTP ${status})`);
        console.log("[Apify]    Fix: apify.com → Settings → API & Integrations → NAYI token banao → .env mein APIFY_TOKEN=... update karo → nodemon restart.");
        return false;
    }
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function handleRegex(handle) {
    return new RegExp(
        "^https?://(?:[a-z0-9.-]+\\.)?tiktok\\.com/@" +
            escapeRegex(handle) + "/video/",
        "i"
    );
}

function isAllowedAccount(video) {
    return ALLOWED_USERNAMES.some(h => handleRegex(h).test(video.webVideoUrl || ""));
}

function detectCreator(item) {
    const username = (
        item.authorMeta?.name ||
        ""
    ).toLowerCase();

    const nickname = (
        item.authorMeta?.nickName ||
        ""
    ).toLowerCase();

    if (
        username.includes("omari") ||
        nickname.includes("omari")
    ) {
        return "Omar";
    }

    if (
        username.includes("dilan") ||
        nickname.includes("dilan")
    ) {
        return "Dylan";
    }

    if (
        username.includes("safia") ||
        nickname.includes("safia")
    ) {
        return "Sufiya";
    }

    return "Other";
}

function normalizeVideo(item) {
    const videoId =
        item.id ||
        item.videoId ||
        item.webVideoUrl?.split("/video/")[1]?.split("?")[0] ||
        "";

    if (!videoId)
        return null;

    return {
        videoId: String(videoId),
        creator: detectCreator(item),
        username: item.authorMeta?.name || "",
        nickname: item.authorMeta?.nickName || "",
        title: item.text || "",
        description: item.text || "",
        thumbnail:
            item.videoMeta?.coverUrl ||
            item.covers?.default ||
            item.covers?.dynamic ||
            item.covers?.origin ||
            "",
        playUrl: item.videoUrl || "",
        webVideoUrl: item.webVideoUrl || "",
        musicName: item.musicMeta?.musicName || "",
        musicAuthor: item.musicMeta?.musicAuthor || "",
        duration: item.videoMeta?.duration || 0,
        views: Number(item.playCount || 0),
        likes: Number(item.diggCount || 0),
        comments: Number(item.commentCount || 0),
        shares: Number(item.shareCount || 0),
        saves: Number(item.collectCount || 0),
        hashtags: (item.hashtags || []).map(h => typeof h === "string" ? h : (h.name || "")).filter(Boolean),
        avatar: item.authorMeta?.avatar || "",
        verified: item.authorMeta?.verified || false,
        videoLanguage: item.textLanguage || "",
        country: item.region || "",
        createTime: item.createTimeISO
            ? new Date(item.createTimeISO)
            : item.createTime
                ? new Date(item.createTime * 1000)
                : new Date(),
        source: "Apify",
        isTrending: false,
        isActive: true
    };
}

async function connectDB() {
    await mongoose.connect(process.env.MONGO_URI);
    console.log("✅ MongoDB Connected");
}

async function fetchVideosBySearch(handle, limit = 100) {
    if (!APIFY_TOKEN) {
        console.log("[Apify] APIFY_TOKEN not configured, skipping");
        return [];
    }

    try {
        console.log(`[Apify] Searching TikTok videos for @${handle}...`);
        
        // Use searchQueries mode which returns more recent videos than profiles mode
        // Increased limit to 100 to catch more recent videos
        const runResponse = await axios.post(
            `https://api.apify.com/v2/acts/${TIKTOK_SCRAPER_ACTOR_ID}/runs?token=${APIFY_TOKEN}`,
            {
                searchQueries: [handle],
                resultsLimit: limit
            },
            {
                timeout: 60000,
                headers: { "Content-Type": "application/json" }
            }
        );

        const runId = runResponse.data.data.id;
        console.log(`[Apify] Search run started: ${runId}`);

        // Wait for completion
        let attempts = 0;
        while (attempts < 80) {
            await new Promise(r => setTimeout(r, 5000));
            const runStatus = await axios.get(
                `https://api.apify.com/v2/actor-runs/${runId}?token=${APIFY_TOKEN}`
            );
            
            const status = runStatus.data.data.status;
            console.log(`[Apify] Run status: ${status}`);
            
            if (status === "SUCCEEDED") {
                // Get results
                const dataset = await axios.get(
                    `https://api.apify.com/v2/datasets/${runStatus.data.data.defaultDatasetId}/items?token=${APIFY_TOKEN}&limit=${limit * 2}`
                );
                
                const items = dataset.data;
                if (items && items.length > 0) {
                    // Filter to only include videos BY the target account (not mentioning it)
                    const filtered = items.filter(item => {
                        const author = (item.authorMeta?.name || "").toLowerCase();
                        return author === handle.toLowerCase();
                    });
                    
                    const normalized = filtered.map(normalizeVideo).filter(Boolean);
                    console.log(`[Apify] Found ${normalized.length} videos BY @${handle} (from ${items.length} search results)`);
                    return normalized;
                }
                return [];
            } else if (status === "FAILED") {
                console.error(`[Apify] Run failed: ${runStatus.data.data.statusMessage}`);
                return [];
            }
            
            attempts++;
        }
        
        console.error("[Apify] Timeout waiting for run completion");
        return [];
    } catch (err) {
        console.error("[Apify] Search fetch failed:", err.message);
        if (err.response) {
            console.error("[Apify] Response status:", err.response.status);
        }
        return [];
    }
}

async function fetchVideosByProfile(handle) {
    if (!APIFY_TOKEN) {
        console.log("[Apify] APIFY_TOKEN not configured, skipping");
        return [];
    }

    try {
        console.log(`[Apify] Fetching TikTok profile videos for @${handle}...`);
        
        // Use profiles mode as fallback - increased limit to 50
        const runResponse = await axios.post(
            `https://api.apify.com/v2/acts/${TIKTOK_SCRAPER_ACTOR_ID}/runs?token=${APIFY_TOKEN}`,
            {
                profiles: [handle],
                resultsLimit: 50
            },
            {
                timeout: 60000,
                headers: { "Content-Type": "application/json" }
            }
        );

        const runId = runResponse.data.data.id;
        console.log(`[Apify] Profile run started: ${runId}`);

        let attempts = 0;
        while (attempts < 80) {
            await new Promise(r => setTimeout(r, 5000));
            const runStatus = await axios.get(
                `https://api.apify.com/v2/actor-runs/${runId}?token=${APIFY_TOKEN}`
            );
            
            const status = runStatus.data.data.status;
            console.log(`[Apify] Run status: ${status}`);
            
            if (status === "SUCCEEDED") {
                const dataset = await axios.get(
                    `https://api.apify.com/v2/datasets/${runStatus.data.data.defaultDatasetId}/items?token=${APIFY_TOKEN}&limit=100`
                );
                
                const items = dataset.data;
                if (items && items.length > 0) {
                    const normalized = items.map(normalizeVideo).filter(Boolean);
                    console.log(`[Apify] Fetched ${normalized.length} profile videos for @${handle}`);
                    return normalized;
                }
                return [];
            } else if (status === "FAILED") {
                console.error(`[Apify] Run failed: ${runStatus.data.data.statusMessage}`);
                return [];
            }
            
            attempts++;
        }
        
        console.error("[Apify] Timeout waiting for run completion");
        return [];
    } catch (err) {
        console.error("[Apify] Profile fetch failed:", err.message);
        if (err.response) {
            console.error("[Apify] Response status:", err.response.status);
        }
        return [];
    }
}

// Token-free mirror fallback (www.tikwm.com user/posts).
// Apify dono modes se kuch nahi de to ye chalta hai. Kuch IPs (khaas kar
// residential/gharelu connections) par Cloudflare pass hota hai aur poori
// video list mil jati hai; blocked IPs par ye gracefully [] deta hai aur
// DB ka purana real data waise hi serve hota rahega.
async function fetchVideosByMirror(handle, limit = 50) {
    try {
        console.log(`[Mirror] Fetching TikTok profile videos for @${handle} via tikwm (paginated)...`);

        // Cursor pagination — har page ~50 videos, jab tak hasMore hai (max
        // 20 pages = ~1000 videos). Purane version sirf PEHLA page leta tha
        // is liye profile ki purani videos DB mein kabhi aati hi nahi thin.
        const rawItems = [];
        let cursor = 0;
        for (let page = 0; page < 20; page++) {
            const res = await axios.get(
                "https://www.tikwm.com/api/user/posts",
                {
                    params: { unique_id: handle, count: limit, cursor },
                    headers: {
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
                        Accept: "application/json"
                    },
                    timeout: 20000
                }
            );

            const data = res.data;
            const list = data && data.code === 0 && data.data && Array.isArray(data.data.videos)
                ? data.data.videos
                : null;

            if (!list || list.length === 0) break;

            rawItems.push(...list);
            console.log(`[Mirror]   page ${page + 1}: +${list.length} videos (total ${rawItems.length})`);

            const hasMore = Boolean(data.data.hasMore);
            const nextCursor = Number(data.data.cursor);
            if (!hasMore || !isFinite(nextCursor) || nextCursor <= cursor) break;
            cursor = nextCursor;
            // tikwm free tier ~1 req/sec — courtesy delay
            await new Promise(r => setTimeout(r, 800));
        }

        if (rawItems.length === 0) {
            console.log(`[Mirror] tikwm did not return a video list for @${handle}`);
            return [];
        }

        const items = rawItems;

        const normalized = items.map(item => {
            const videoId = String(item.video_id || item.id || "");
            if (!videoId) return null;

            const author = item.author || {};
            const play = item.play || "";
            // tikwm kabhi relative path (/video/...) deta hai, kabhi poori URL
            const playUrl = play && !/^https?:\/\//.test(play)
                ? "https://www.tikwm.com" + play
                : play;

            return {
                videoId,
                creator: detectCreator({
                    authorMeta: {
                        name: (author.unique_id || "").toLowerCase(),
                        nickName: (author.nickname || "").toLowerCase()
                    }
                }),
                username: author.unique_id || handle,
                title: item.title || "",
                description: item.title || "",
                thumbnail: item.origin_cover || item.cover || "",
                playUrl,
                webVideoUrl: `https://www.tiktok.com/@${handle}/video/${videoId}`,
                musicName: (item.music_info && item.music_info.title) || "",
                musicAuthor: (item.music_info && item.music_info.author) || "",
                duration: Number(item.duration || 0),
                views: Number(item.play_count || 0),
                likes: Number(item.digg_count || 0),
                comments: Number(item.comment_count || 0),
                shares: Number(item.share_count || 0),
                saves: Number(item.collect_count || 0),
                hashtags: [],
                avatar: author.avatar || "",
                verified: Boolean(author.verified),
                videoLanguage: "",
                country: item.region || "",
                createTime: item.create_time
                    ? new Date(Number(item.create_time) * 1000)
                    : new Date(),
                source: "tikwm-mirror",
                isTrending: false,
                isActive: true
            };
        }).filter(Boolean);

        console.log(`[Mirror] Fetched ${normalized.length} videos for @${handle}`);
        return normalized;
    } catch (err) {
        const status = err.response ? err.response.status : "";
        console.log(`[Mirror] tikwm fetch failed${status ? " (HTTP " + status + ")" : ""}: ${err.message}`);
        return [];
    }
}

// Token-free LAST fallback: khud tiktok.com profile page scrape.
// Residential/gharelu IPs (jaise ghar ki Windows machine) par TikTok page
// normally khul jata hai (browser mein bilkul isi tarah khulta hai) aur
// page ke andar __UNIVERSAL_DATA_FOR_REHYDRATION__ script mein profile
// stats + pehli videos ka JSON hota hai. Datacenter IPs par Cloudflare
// 302/challenge de sakta hai — phir ye gracefully [] deta hai.
async function fetchVideosByDirectScrape(handle, limit = 20) {
    try {
        console.log(`[Direct] Scraping tiktok.com/@${handle} page JSON...`);

        const res = await axios.get(`https://www.tiktok.com/@${handle}`, {
            headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9",
                Accept: "text/html,application/xhtml+xml",
                Referer: "https://www.tiktok.com/"
            },
            timeout: 25000,
            maxRedirects: 5
        });

        const html = String(res.data || "");
        const m = html.match(
            /<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application\/json">(.*?)<\/script>/
        );
        if (!m) {
            console.log("[Direct] UNIVERSAL_DATA JSON nahi mila (WAF/challenge page aaya hoga)");
            return [];
        }

        const data = JSON.parse(m[1]);
        const scope = (data && data.__DEFAULT_SCOPE__) || {};
        // Profile page ke mukhtalif versions mein itemList alag keys par hota hai
        const detail = scope["webapp.user-detail"] || {};
        const userPage = scope["webapp.user-page"] || {};
        const items = detail.itemList || userPage.itemList || [];

        if (!Array.isArray(items) || items.length === 0) {
            console.log("[Direct] itemList khali hai (page par videos embed nahi hue)");
            return [];
        }

        const normalized = items.slice(0, limit).map(item => {
            const videoId = String(item.id || "");
            if (!videoId) return null;

            // Allowlist guard — author isi handle ka hona chahiye
            const authorId = String(
                (item.author && item.author.uniqueId) || ""
            ).toLowerCase();
            if (authorId && authorId !== handle) return null;

            const v = item.video || {};
            const s = item.stats || {};
            const author = item.author || {};

            return {
                videoId,
                creator: detectCreator({
                    authorMeta: {
                        name: authorId,
                        nickName: String(author.nickname || "").toLowerCase()
                    }
                }),
                username: authorId || handle,
                title: item.desc || "",
                description: item.desc || "",
                thumbnail: v.originCover || v.cover || v.dynamicCover || "",
                playUrl: v.playAddr || "",
                webVideoUrl: `https://www.tiktok.com/@${handle}/video/${videoId}`,
                musicName: (item.music && item.music.title) || "",
                musicAuthor: (item.music && item.music.authorName) || "",
                duration: Number(v.duration || 0),
                views: Number(s.playCount || 0),
                likes: Number(s.diggCount || 0),
                comments: Number(s.commentCount || 0),
                shares: Number(s.shareCount || 0),
                saves: Number(s.collectCount || 0),
                hashtags: (item.desc || "").match(/#[\p{L}\p{N}_]+/gu) || [],
                avatar: author.avatarLarger || author.avatarMedium || "",
                verified: Boolean(author.verified),
                videoLanguage: "",
                country: item.locationCreated || "",
                createTime: item.createTime
                    ? new Date(Number(item.createTime) * 1000)
                    : new Date(),
                source: "direct-scrape",
                isTrending: false,
                isActive: true
            };
        }).filter(Boolean);

        console.log(`[Direct] Scraped ${normalized.length} videos for @${handle}`);
        return normalized;
    } catch (err) {
        const status = err.response ? err.response.status : "";
        console.log(`[Direct] tiktok.com scrape failed${status ? " (HTTP " + status + ")" : ""}: ${err.message}`);
        return [];
    }
}

// Core sync function that can be called programmatically
async function syncVideosCore(options = {}) {
    const { disconnectAfter = true } = options;
    
    await connectDB();

    // Token pehle validate karo — invalid token par Apify sources chalenge
    // hi nahi aur console par turant clear fix message aayega.
    const apifyOk = await validateApifyToken();

    try {
        let allVideos = [];
        const seenVideoIds = new Set();
        
        // Fetch videos for each allowed creator using search (better for recent videos)
        for (const handle of ALLOWED_USERNAMES) {
            // Try search mode first (finds more recent videos)
            const searchVideos = await fetchVideosBySearch(handle, 50);

            // Also try profile mode as fallback
            const profileVideos = await fetchVideosByProfile(handle);

            // Combine and deduplicate
            let combined = [...searchVideos, ...profileVideos];

            // Apify se kuch nahi mila (token expire / quota khatam / API down)?
            // To token-free tikwm mirror fallback try karo — real data hi aata
            // hai, invent kuch nahi hota. Blocked IP par [] aur aage barh jata hai.
            if (combined.length === 0) {
                const mirrorVideos = await fetchVideosByMirror(handle, 50);
                combined = [...combined, ...mirrorVideos];
            }

            // Aakhri fallback: khud tiktok.com profile page scrape — ghar ke
            // residential IPs par ye aksar chal jata hai (Apify aur mirror dono
            // fail hon to bhi videos aati rehti hain).
            if (combined.length === 0) {
                const directVideos = await fetchVideosByDirectScrape(handle, 20);
                combined = [...combined, ...directVideos];
            }

            for (const video of combined) {
                if (!seenVideoIds.has(video.videoId)) {
                    seenVideoIds.add(video.videoId);
                    allVideos.push(video);
                }
            }
        }

        if (!allVideos.length) {
            console.log("❌ No videos found.");
            // ACTIONABLE diagnosis — user ko seedha pata chale kya karna hai
            if (!APIFY_TOKEN) {
                console.log("   ↳ Wajah: APIFY_TOKEN set nahi hai + tikwm mirror Cloudflare-blocked (403) + TikTok direct WAF-blocked.");
                console.log("   ↳ Fix: apify.com account → API token .env mein APIFY_TOKEN=... daalo → restart.");
            } else if (!apifyOk) {
                console.log("   ↳ Wajah: APIFY_TOKEN invalid/expired — Apify ne data nahi diya (mirror bhi 403, direct bhi WAF).");
                console.log("   ↳ Fix: apify.com → Settings → API & Integrations → nayi token → .env update → restart.");
            } else {
                console.log("   ↳ Wajah: Apify token sahi hai par runs khaali aaye (search+profile dono) + mirror 403 + direct WAF.");
                console.log("   ↳ Fix: apify.com dashboard → Actor runs → last run ki status/dataset check karo (quota khatam ya actor change ho sakta hai).");
            }
            return { inserted: 0, updated: 0, skipped: 0, total: 0 };
        }

        console.log("");
        console.log(`🚀 Syncing ${allVideos.length} unique videos...`);
        console.log("");

        let inserted = 0;
        let updated = 0;
        let skipped = 0;

        for (let i = 0; i < allVideos.length; i++) {
            const video = allVideos[i];

            if (!video.videoId || video.videoId === "undefined") {
                skipped++;
                continue;
            }

            // Videos from unrelated/fan/lookalike accounts are stored
            // inactive so they can never leak through any endpoint.
            video.isActive = isAllowedAccount(video);

            // Production DB has a NON-sparse unique index on tiktok_id,
            // so every doc must carry a unique value (missing counts as
            // null and would collide). The TikTok video id itself is the
            // canonical unique TikTok id.
            video.tiktok_id = String(video.videoId);
            delete video.nickname; // display-only field, not in schema

            const exists = await Video.exists({
                videoId: video.videoId
            });

            await Video.findOneAndUpdate(
                { videoId: video.videoId },
                { $set: video },
                { upsert: true, returnDocument: 'after', runValidators: true }
            );

            if (exists)
                updated++;
            else
                inserted++;

            process.stdout.write(
                `\r📦 ${i + 1}/${allVideos.length} | New:${inserted} | Updated:${updated} | Skipped:${skipped}`
            );
        }

        console.log("\n");
        console.log("=================================");
        console.log("✅ Sync Completed");
        console.log("=================================");
        console.log("Inserted :", inserted);
        console.log("Updated  :", updated);
        console.log("Skipped  :", skipped);
        console.log("Total    :", allVideos.length);
        console.log("=================================");

        return { inserted, updated, skipped, total: allVideos.length };

    } catch (err) {
        console.log("");
        console.error("❌ Sync Error:");
        console.error(err);
        throw err;
    } finally {
        if (disconnectAfter) {
            await mongoose.disconnect();
            console.log("");
            console.log("🔒 MongoDB Disconnected");
        }
    }
}

// Manual command wrapper (exits process after sync)
async function syncVideos() {
    try {
        await syncVideosCore({ disconnectAfter: true });
        process.exit(0);
    } catch (err) {
        console.error("Sync failed:", err);
        process.exit(1);
    }
}

// Export core function for programmatic use
module.exports = { syncVideosCore };

// Run manual sync if called directly
if (require.main === module) {
    syncVideos();
}
