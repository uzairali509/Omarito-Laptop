const express = require("express");
const router = express.Router();
const jwt = require("jsonwebtoken");
const LoginLog = require("../models/LoginLog");

// =======================
// VISITOR / LOGIN TRACKING
// =======================
// POST /api/track/login   -> har page visit / login pe log save hota hai
// GET  /api/track/logins  -> admin key ke saath saare logs (visitors.html use karta hai)
//
// IMPORTANT (imandari se):
//   - MAC address: browser/website ko MAC address KABHI nahi milta — ye kisi bhi
//     website ke liye technically impossible hai. Isliye ye field store nahi hoti.
//   - GPS location: browser permission popup ke BAAD hi milti hai (tracker.js).
//   - City/region/country: IP se approximate milta hai (ip-api.com, free, no key).

const ADMIN_KEY = process.env.ADMIN_KEY || "omarito-admin-2026";

// Public IP check — local/private IPs (localhost, 192.168.x, 10.x) pe
// ip-api.com call bekar hai, skip karo.
function isPublicIp(ip) {
    if (!ip) return false;
    const clean = String(ip).replace(/^::ffff:/, "").toLowerCase();
    if (clean === "::1" || clean === "localhost") return false;
    if (clean.startsWith("127.") || clean.startsWith("10.") || clean.startsWith("192.168.")) return false;
    if (clean.startsWith("172.")) {
        const second = parseInt(clean.split(".")[1], 10);
        if (second >= 16 && second <= 31) return false;
    }
    if (clean.startsWith("fc") || clean.startsWith("fd") || clean.startsWith("fe80")) return false;
    return true;
}

// Client ka asli IP (proxy/live hosting ke peeche x-forwarded-for)
function clientIp(req) {
    const xf = req.headers["x-forwarded-for"];
    if (xf) return String(xf).split(",")[0].trim();
    if (req.socket && req.socket.remoteAddress) return String(req.socket.remoteAddress);
    return "";
}

// IP se city/region/country + lat/lon — free API, 3s timeout, fail ho to
// khali chhod do. ip-api.com LAT/LON bhi deta hai (approx location) — isi
// se visitors page ke Latitude/Longitude columns bharte hain jab GPS na
// mile (GPS sirf browser permission ke baad tracker.js se aata hai).
async function ipGeo(ip) {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(
            `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,city,regionName,country,timezone,lat,lon`,
            { signal: controller.signal }
        );
        clearTimeout(timer);
        const d = await res.json();
        if (d && d.status === "success") {
            return {
                city: d.city || "",
                region: d.regionName || "",
                country: d.country || "",
                timezone: d.timezone || "",
                latitude: typeof d.lat === "number" ? d.lat : null,
                longitude: typeof d.lon === "number" ? d.lon : null,
                geoSource: "ip"
            };
        }
    } catch (e) {
        // network slow / blocked — koi masla nahi, log phir bhi save hoga
    }
    return {
        city: "", region: "", country: "", timezone: "",
        latitude: null, longitude: null,
        geoSource: "none"
    };
}

// Server ki APNI public network location (ip-api bina IP param ke caller
// ka geo deta hai). Localhost/LAN logins ke liye use hota hai — browser
// aur server isi machine/network par hote hain, to server ki public IP
// location hi client ki real location hoti hai (asli data, fake nahi).
async function ipGeoSelf() {
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(
            `http://ip-api.com/json/?fields=status,city,regionName,country,timezone,lat,lon`,
            { signal: controller.signal }
        );
        clearTimeout(timer);
        const d = await res.json();
        if (d && d.status === "success") {
            return {
                city: d.city || "",
                region: d.regionName || "",
                country: d.country || "",
                timezone: d.timezone || "",
                latitude: typeof d.lat === "number" ? d.lat : null,
                longitude: typeof d.lon === "number" ? d.lon : null,
                geoSource: "ip"
            };
        }
    } catch (e) { /* fail — local-network fallback neeche */ }
    return { city: "", region: "", country: "", timezone: "", latitude: null, longitude: null, geoSource: "none" };
}

// Request ka GEO nikalna — EK jagah, dono flows (tracker POST + login/signup
// form INSERT) isi helper ko use karte hain:
//   public IP  -> us IP ka geo (ip-api)
//   local/LAN IP -> server ki apni public network location (localhost par
//                   browser aur server same machine hote hain — ye hi real
//                   location hai) — lat/lon ab bhi bharte hain, '--' nahi
async function geoForRequest(ip) {
    if (isPublicIp(ip)) return ipGeo(ip);
    const self = await ipGeoSelf();
    if (self.geoSource === "ip") {
        return { ...self, city: self.city || "local-network" };
    }
    return {
        city: "local-network", region: "", country: "", timezone: "",
        latitude: null, longitude: null,
        geoSource: "none"
    };
}

// Number safely parse karo — missing/null/empty pe null rakho (0 nahi banana!)
function numOrNull(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// ---------- POST /api/track/login ----------
router.post("/api/track/login", async (req, res) => {
    try {
        const b = req.body || {};
        const ip = clientIp(req);
        const userAgent = String(req.headers["user-agent"] || "").slice(0, 500);

        // Optional: JWT cookie se user pehchano (login ke case mein)
        let userId = null;
        let username = "";
        let email = "";
        try {
            const token = req.cookies && req.cookies.token;
            if (token && process.env.JWT_SECRET) {
                const payload = jwt.verify(token, process.env.JWT_SECRET);
                const User = require("../models/User");
                const u = await User.findById(payload.id).lean();
                if (u) {
                    userId = u._id;
                    username = u.username || [u.firstname, u.lastname].filter(Boolean).join(" ") || "";
                    email = u.email || "";
                }
            }
        } catch (_) {
            // token invalid / login nahi — phir bhi visit log hogi
        }

        // GPS data (tracker.js bhejta hai — user permission ke baad)
        const latitude = numOrNull(b.latitude);
        const longitude = numOrNull(b.longitude);
        const altitude = numOrNull(b.altitude);
        const accuracy = numOrNull(b.accuracy);
        const hasGps = latitude !== null && longitude !== null;

        // IP se approx location (public IP -> us IP ka geo, local/LAN IP ->
        // server ki apni network location — geoForRequest dekho)
        const geo = await geoForRequest(ip);

        // FIX: GPS na mile (permission denied / desktop browser) to IP-geo ke
        // approximate coordinates fallback — visitors page par lat/lon '--'
        // ki jagah asli (approx) values dikhengi. GPS mile to wahi best hai.
        const latFinal = hasGps ? latitude : geo.latitude;
        const lonFinal = hasGps ? longitude : geo.longitude;

        await LoginLog.create({
            userId,
            username,
            email,
            reason: String(b.reason || "visit").slice(0, 32),
            ip,
            userAgent,
            timezone: String(b.timezone || geo.timezone || "").slice(0, 100),
            latitude: latFinal,
            longitude: lonFinal,
            altitude,
            accuracy,
            city: geo.city,
            region: geo.region,
            country: geo.country,
            geoSource: hasGps ? "gps" : geo.geoSource,
            screen: String(b.screen || "").slice(0, 40),
            language: String(b.language || "").slice(0, 40),
            page: String(b.page || "").slice(0, 300)
        });

        res.json({ success: true });
    } catch (err) {
        // Tracking fail hona site kabhi nahi torne chahiye
        console.error("POST /api/track/login error:", err.message);
        res.json({ success: false });
    }
});

// ---------- GET /api/track/logins (admin only) ----------
router.get("/api/track/logins", async (req, res) => {
    try {
        if (String(req.query.key || "") !== ADMIN_KEY) {
            return res.status(403).json({ success: false, error: "Invalid admin key" });
        }
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit) || 200));
        const logs = await LoginLog.find().sort({ createdAt: -1 }).limit(limit).lean();
        res.json({ success: true, count: logs.length, logs });
    } catch (err) {
        console.error("GET /api/track/logins error:", err.message);
        res.status(500).json({ success: false, error: "Failed to load logs" });
    }
});

// =======================
// recordLoginLog(req, user, reason) — SHARED HELPER (INSERT)
// authController.loginUser har SUCCESSFUL login par ise call karta hai,
// is liye "new login" ka record HAMESHA ban jata hai — chahe login kisi bhi
// page/form se hua ho. Ye server-side hai, is liye frontend/tracker.js ke
// chalne par depend NahI karta.
//   user = User document (ya null — phir sirf IP/device save hota hai)
//   reason = "login" (ya "visit")
// =======================
async function recordLoginLog(req, user, reason = "login") {
    const ip = clientIp(req);
    const userAgent = String(req.headers["user-agent"] || "").slice(0, 500);

    // GPS server-side nahi hota (browser permission chahiye) — ye sirf
    // tracker.js wale POST se aata hai. Login form POST mein GPS null rahega,
    // is liye IP-geo ke approximate lat/lon fallback use hote hain —
    // visitors page ke Latitude/Longitude columns khali '--' nahi rehte.
    // (local/LAN IP par server ki apni public network location use hoti hai)
    const geo = await geoForRequest(ip);

    await LoginLog.create({
        userId: user && user._id ? user._id : null,
        username: user ? (user.username || [user.firstname, user.lastname].filter(Boolean).join(" ") || "") : "",
        email: user ? (user.email || "") : "",
        reason: String(reason || "login").slice(0, 32),
        ip,
        userAgent,
        timezone: String((geo && geo.timezone) || "").slice(0, 100),
        latitude: (geo && geo.latitude != null) ? geo.latitude : null,
        longitude: (geo && geo.longitude != null) ? geo.longitude : null,
        altitude: null, // altitude sirf GPS se aata hai (IP geo mein nahi hota)
        accuracy: null,
        city: geo.city,
        region: geo.region,
        country: geo.country,
        geoSource: (geo && geo.geoSource) || "none",
        screen: "",
        language: "",
        page: "/login (form POST)"
    });
}

module.exports = router;
module.exports.recordLoginLog = recordLoginLog;
module.exports.ADMIN_KEY = ADMIN_KEY;
