// =======================
// OMARI.TO — VISITOR TRACKER
// Har page load / login pe backend ko bhejta hai:
//   timezone, screen, language, page + GPS (lat/lon/altitude/accuracy)
// Server khud IP + user-agent + user account save karta hai.
//
// NOTE:
//  - GPS ke liye browser PERMISSION POPUP aayega — ye normal hai, har
//    website ko location ke liye permission leni parti hai.
//  - MAC address kisi bhi website ko nahi mil sakta — browser deta hi nahi.
// =======================
(function () {
    var API_BASE = (window.location.port === "3000") ? "" : "http://localhost:3000";
    var STORAGE_KEY = "omarito_last_track";
    var COOLDOWN_MS = 30 * 60 * 1000; // 30 min — ek user ko baar baar log na karo

    function basics() {
        var tz = "";
        try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { }
        return {
            page: window.location.href,
            screen: window.screen ? window.screen.width + "x" + window.screen.height : "",
            language: navigator.language || "",
            timezone: tz
        };
    }

    // GPS — permission popup aata hai; user mana kare ya GPS na ho to khali aayega
    function geo() {
        return new Promise(function (resolve) {
            if (!navigator.geolocation) return resolve({});
            navigator.geolocation.getCurrentPosition(
                function (pos) {
                    resolve({
                        latitude: pos.coords.latitude,
                        longitude: pos.coords.longitude,
                        altitude: pos.coords.altitude,     // null ho sakta hai (desktop pe)
                        accuracy: pos.coords.accuracy
                    });
                },
                function () { resolve({}); },              // permission denied / timeout
                { timeout: 8000, maximumAge: 300000 }
            );
        });
    }

    async function ping(reason) {
        try {
            // Visit cooldown — login pings hamesha jaate hain
            var last = Number(localStorage.getItem(STORAGE_KEY) || 0);
            if (reason === "visit" && Date.now() - last < COOLDOWN_MS) return;

            // Sirf logged-in users track karte hain
            var r = await fetch(API_BASE + "/user", { credentials: "include" });
            if (!r.ok) return;
            var d = await r.json();
            if (!d || d.success !== true || !d.user) return;

            var g = await geo();
            await fetch(API_BASE + "/api/track/login", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(Object.assign({}, basics(), g, { reason: reason }))
            });
            localStorage.setItem(STORAGE_KEY, String(Date.now()));
        } catch (e) { /* silent — tracking kabhi page na tore */ }
    }

    // Page load pe auto ping
    if (document.readyState === "complete") ping("visit");
    else window.addEventListener("load", function () { ping("visit"); });

    // Login pages ke liye manual hook — login success ke baad call karo:
    //   window.omaritoTrack('login');
    window.omaritoTrack = ping;
})();
