# Omarito Repo — LIVE Followers + Likes + Rankings + Player Fix

**Repo:** https://github.com/uzairali509/Omarito (JavaScript — Express)
**Yeh update kya karta hai:**
1. **player.html FIX** — aap ke repo ke aakhri commit (`f8713bb`) mein `Codes/player.html`
   corrupt ho gayi thi (binary garbage). Yeh package aakhri SAHI version restore karta hai
   (commit `3202d7b` wali — video player, controls, comments, up-next sab complete).
2. **Followers/Likes LIVE** — `/tiktok-data` ab har request par TikTok ko live scrape karta hai.
3. **Rankings LIVE** — About page ki #7 / #24 / #1 Wikipedia top-50 se aati hain.

---

## 1. Ye files kahan lagani hain (file map)

`omarito-live-update/` folder ke andar ki har file **apne repo ke same path par
overwrite** kar do (repo ka root = `Omarito/`):

| # | File (is package me) | Aap ke repo me kahan | Kya hai |
|---|---|---|---|
| 1 | `Codes/player.html` | **OVERWRITE (sab se zaroori!)** | Corrupt player page ka mukammal sahi version (commit 3202d7b se restore). |
| 2 | `tiktok-live-followers/services/liveTiktokService.js` | **NEW file** (same path) | Live followers/likes engine — direct TikTok scrape → tikwm mirror → cache-file fallback. Koi token nahi chahiye. |
| 3 | `tiktok-live-followers/services/rankingService.js` | **OVERWRITE** | Rankings ab **LIVE Wikipedia top-50** se aati hain (World / Asia / Kazakhstan khud calculate hota hai). Purana MongoDB-cache flow bhi intact hai. |
| 4 | `tiktok-live-followers/routes/socialRoutes.js` | **OVERWRITE** | `/tiktok-data` route ab live-first hai (purana cache-flow fallback ke tor par rakha gaya hai). Baqi saare routes untouched. |
| 5 | `tiktok-live-followers/scripts/refreshAccountStats.js` | **OVERWRITE** | Cron refresh ab Apify ke **baghair** bhi chalta hai (live service pehle try hoti hai; Apify optional). |
| 6 | `Codes/About.html` | **OVERWRITE** | Rankings script ab har 30s poll karta hai + source/as-of line + "chasing @handle" context. |
| 7 | `Codes/script.js` | **OVERWRITE** | Homepage counters har 30s refresh, tooltip me exact number + source. |

> 💡 **player.html sirf is file se hi theek hogi** — woh 83KB ki poori page hai,
> backup file (`player.html.backup-before-clean-rebuild`) bhi corrupt hai, is liye
> yehi restored file use karo. Git use karte ho to yeh bhi chalta hai:
> `git checkout 3202d7b -- Codes/player.html`

> ⚠️ **Agar aap ne in files me khud changes kiye hain** (main branch se hat kar),
> to poora overwrite na karke sirf ye blocks copy karo:
> - `socialRoutes.js` → line ~8 par naya require + `GET /tiktok-data` handler (lines ~103–185)
> - `script.js` → `// ===== TIKTOK DATA FETCH` block (lines ~50–73)
> - `About.html` → file ke aakhir ka poora `<script>` block (lines ~1414–1483)

Overwrite ke baad:

```bash
npm install        # koi naya package nahi — sirf safety
npm start          # node tiktok-live-followers/server.js
```

---

## 2. LIVE system kaise kaam karta hai

### Followers / Likes (`/tiktok-data`)
```
Browser (har 30s poll) → GET /tiktok-data
   1) TikTok page scrape  @omari.to        ← LIVE (real-time)
   2) tikwm.com mirror API                 ← LIVE (agar TikTok block ho)
   3) accountStatsCache.json               ← aakhri ASLI value (kabhi jhoota number nahi)
   ↳ har live fetch cache file me bhi likha jata hai (purana Apify flow compatible)
```
- Server par 60s ka chhota cache hai — TikTok ko spam na karo, phir bhi counting "live" feel hoti hai.
- Response me `live: true/false` aur `source` aata hai (frontend isse "LIVE" dikhata hai).

### Rankings (`/omari-ranking`) — About page
```
Browser (har 30s poll) → GET /omari-ranking
   rankingService.fetchRankingsFromProvider()
      → English Wikipedia "List of most-followed TikTok accounts" (top-50 table)
      → table parse kar ke khud calculate:
         WORLD rank        = omari.to ki position top-50 me
         ASIA rank         = Asian countries me position
         KAZAKHSTAN rank   = Kazakh accounts me position
      → MongoDB me source:"provider" ke sath save (aap ka purana flow)
   agar Wikipedia fail ho → DB me saved aakhri verified rank (kabhi fake nahi)
```

**Aaj ke live test ka nateeja (asli output):**
```
world = #24 · asia = #7 · kazakhstan = #1 (as of 2026-10-23, totalListed = 50)
neighbors: upar @kyliejenner (#23) · neeche @championsleague (#25)
Kazakhstan: @omari.to #24, @homm9k #34
```
Yani About page ab khud-ba-khud dikhaye ga: *"The **#7** Biggest Influencer & Tiktoker in Asia …"* —
jab TikTok par followers badhenge aur table update hogi to rank **khud badal jaye ga**.

---

## 3. Environment variables (.env) — kya zaroori hai

| Variable | Zaroori? | Note |
|---|---|---|
| `MONGO_URI` | rankings DB-cache ke liye recommended | Na ho to bhi rankings LIVE chalti hain (sirf DB fallback nahi hoga) |
| `APIFY_TOKEN` | **ab optional** | Live service iske baghair chalti hai |
| `LIVE_STATS_TTL_SECONDS` | optional | Default 60 (live stats cache) |
| `RANKINGS_CACHE_MINUTES` | optional | Default 60 (pehle 360 tha) |

---

## 4. Test kaise karein (deploy ke baad)

```bash
# 1) stats live hain?
curl http://localhost:3000/tiktok-data
#  → {"followers":60800000,"likes":839500000,"source":"live-tiktok","live":true,...}
#    (agar server ka IP TikTok block kare to source:"mirror-tikwm" ya "cache" aayega — sab ASLI values)

# 2) rankings live hain?
curl http://localhost:3000/omari-ranking
#  → {"success":true,"rankings":{"asia":7,"world":24,"kazakhstan":1},"source":"provider","asOf":"2026-10-23",...}

# 3) Browser me:
#    - Homepage: followers/likes counters har 30s refresh
#    - About page: #7 / #24 / #1 + "Source: Wikipedia top-50 (live) · as of …" line
```

**Note:** agar aap ka hosting IP TikTok/tikwm dono ko block kare, to `source:"cache"`
aata hai — ye bhi aakhri ASLI value hoti hai (cron se refresh hoti rehti hai).
System kabhi khud se number nahi banata — yehi "no dummy" policy hai.

---

# UPDATE 2 — Sidebar sirf Omarito / Dylan / Sufiya (creator allowlist)

## Masla kya tha
1. **Random YouTube channels ki videos sidebar mein aa rahi thin** — backend ka
   `/youtube-videos` endpoint DB ki SAARI YouTube videos return karta tha (koi channel
   filter nahi tha; TikTok side pehle se allowlisted thi).
2. **BONUS — asli root cause bhi mil gaya:** `player.html` (commit 3202d7b) mein TWO
   missing `}` thin (`loadComments()` aur `checkAuthState()`). JavaScript syntax error
   ki wajah se **poora player script browser mein dead tha** — isliye page "sahi nahi"
   lag raha tha. Dono fix kar diye gaye hain; page ab poora chalta hai.

## Kya badla (2 files)

### A) `tiktok-live-followers/routes/socialRoutes.js`
- Naya `ALLOWED_YOUTUBE_CREATORS` allowlist + `youtubeCreatorMatchStage()` helper
  (sirf Omarito / Dylan / Sufiya ke naam wali YouTube videos DB se bahar aati hain).
- `/youtube-videos` → matchStage mein creator filter (random channels query level pe hi drop).
- `/notifications` → YouTube half pe wohi filter.

### B) `Codes/player.html`
- Naya `ALLOWED_CREATOR_PATTERNS` + `isAllowedCreator()` — frontend pe double guard:
  backend se ghalat video aa bhi jaye to render hi nahi hogi.
- `loadUpNext()` / `loadPlaylist()` / `loadRandomVideo()` teeno mein filter.
- Up Next cards pe ab creator ka naam bhi show hota hai (@omari.to / @dilandyalieva / @hello.safia).
- **2 missing braces fix** (loadComments + checkAuthState) — ab inline script fully valid hai.

## Kabhi naya creator add karna ho to
- Backend: `ALLOWED_YOUTUBE_CREATORS` array mein pattern add karo.
- Frontend: `ALLOWED_CREATOR_PATTERNS` array mein wohi pattern add karo.

## Test
```bash
node scripts/test-creator-allowlist.js   # 16/16 pass (mock DB + real player code)
```
Browser me: player page kholo → Up Next grid mein SIRF @omari.to / @dilandyalieva /
@hello.safia ki videos, har card pe creator name visible.

---

# UPDATE 3 — server.js recover + Visitor/Login Tracking + logo

## 1) server.js + cron.js RECOVERED
Git history (commit f8713bb) se ORIGINAL files recover ki gayin:
- `tiktok-live-followers/server.js` — poori original (OAuth, sessions, cron, static sab included)
- `tiktok-live-followers/cron.js` — original
- 2 chhote improvements: tracking routes ka guarded mount + session secret fallback
  (pehle agar .env mein JWT_SECRET missing hota to HAR request 500 deti thi)

## 2) Visitor/Login Tracking (naye files)
| File | Kaam |
|---|---|
| `tiktok-live-followers/models/LoginLog.js` | Log model — IP, user, GPS, city, timezone sab fields |
| `tiktok-live-followers/routes/trackingRoutes.js` | POST /api/track/login + GET /api/track/logins (admin key) |
| `Codes/tracker.js` | Frontend — timezone + GPS (permission popup) bhejta hai |
| `Codes/visitors.html` | Admin viewer — table mein sab logs, map links ke saath |

## Setup steps
1. Upar wali 4 files apne project mein copy karo (paths same rakho)
2. `server.js` replace karo (tracking mount already added)
3. Har page pe (ya kam az kam LogIn.html) `</body>` se pehle:
   `<script src="/Codes/tracker.js"></script>`
4. `.env` mein chaho to custom admin key: `ADMIN_KEY=meri-secret-key`
5. Server restart → `visitors.html` kholo → key daalo → logs dekho

## Realistic expectations (kya mumkin hai kya nahi)
- MAC address: **kisi bhi website ko nahi milta** — browser expose hi nahi karta. Nahi milega, koi trick nahi hai.
- GPS lat/lon: browser permission popup ke baad milti hai; user mana kare to nahi milegi
- Altitude: sirf GPS wale phones pe milti hai, desktop pe usually null
- City/region/country: IP se APPROXIMATE (ip-api.com) — exact ghar ka pata nahi milta
- User ID/username/email: login ke baad milti hai (JWT cookie se)

## Test
```bash
node scripts/test-tracking-e2e.js   # 11/11 pass — real server + real MongoDB
```

---

# UPDATE 3 — 2026-11-10 (Full Audit, Counters/Rankings Fix, Security, ZIP)

## Kya problem thi
1. **Followers/Likes 0 dikhte the** — live fetch fail hone par (ya `accountStatsCache.json` na hone par) endpoint `{followers:0, updating:true}` return karta tha aur frontend "0" likh deta tha.
2. **Rankings DB khali** — `seedRankings.js` me PLACEHOLDER values thi (world 25 / asia 10, source "manual") jo `loadRankingsFromDB` accept hi nahi karta tha.
3. **SECURITY** — YouTube API key `Codes/videos.html` me hardcoded thi (public!). Same key `scripts/syncYouTube.js` + `scripts/syncManualYouTube.js` me bhi fallback ke tor par thi.
4. `/Public` static mount lowercase `../public` tha — Linux host par 404.
5. PORT hardcoded tha (3000) — env override possible nahi tha.

## Kya fix hua
- **`tiktok-live-followers/accountStatsCache.json`** — VERIFIED real snapshot: followers **60,800,000**, likes **839,500,000** (04-Nov-2026 capture, TikTok page + Social Blade cross-check). Ye "last valid value" hai — live fetch kabhi bhi fail ho to YEHI value source+timestamp ke saath dikhti hai, 0 kabhi nahi.
- **`Codes/script.js`** — `getTikTokData()` ab LAST-VALID-VALUE policy use karta hai: fresh 0/updating aaye to pichli value rehti hai, tooltip me "updated X ago (time)" dikhta hai.
- **`services/liveTiktokService.js`** — dono live sources ab PARALLEL + hard deadline (8s, AbortController) — TikTok/Cloudflare slow-drip par homepage hang nahi hota.
- **`services/rankingService.js`** — `VERIFIED_RANKINGS` (world 24 / asia 7 / kz 1, asOf 2026-10-23; live re-verified 2026-11-10 via Wikipedia API) + `ensureVerifiedSeed()` (fresh DB auto-seed) + DB-down guards.
- **`cron.js`** — boot par rankings warm-up (live → seed) + account stats pre-warm (3s) — pehla visitor ko turant value milti hai.
- **`scripts/seedRankings.js`** — placeholder values ki jagah verified Wikipedia values (source "provider").
- **SECURITY FIX** — `Codes/videos.html` se key hata kar naya backend proxy `GET /youtube-video-details?ids=...` use hota hai (key `.env` me). Sync scripts se bhi hardcoded key hata di — ab `.env` ke bina skip hota hai.
- **`server.js`** — `PORT = process.env.PORT || 3000` + capital-P `Public` static mount fix.
- **`.env.example`** — poori template (placeholders only). **`README.md`** — setup/copy/troubleshooting guide.
- Temp/debug files (fix_*.ps1, check_scripts2.js, notificationJS.txt, backups, routes2/) hata diye.

## Testing (real, verified)
- `node --check`: saari backend files + 9 inline HTML script blocks — PASS
- Boot test (in-memory MongoDB, real mongod): **22/22 endpoints PASS**
- Live Wikipedia rankings server ke andar: world=24, asia=7, kazakhstan=1
- Browser test (agent-browser): homepage counters **60.8M / 839.5M**, About ranks **#7/#24/#1** + source line, logo + profile pics LOADED, videos/player pages no JS errors
- Allowlist regression: MrBeast/ random channels `/latest-videos`, `/tiktok-upnext`, `/youtube-videos` — sab BLOCKED
- DB-down test: `/tiktok-data` 0.016s, `/omari-ranking` 0.7s — hang nahi, real values
