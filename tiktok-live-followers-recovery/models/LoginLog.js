const mongoose = require("mongoose");

// =======================
// LoginLog — har login/visit ki poori info yahan save hoti hai
// IP, device, timezone, GPS (lat/lon/altitude), city/country (IP se)
// =======================
const loginLogSchema = new mongoose.Schema(
    {
        // Kaunsa user tha (login ke case mein — warna null)
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        username: { type: String, default: "" },
        email: { type: String, default: "" },

        // Kis wajah se log bana: "login" ya "visit"
        reason: { type: String, default: "visit" },

        // Network / device info (server side capture)
        ip: { type: String, default: "" },
        userAgent: { type: String, default: "" },

        // Browser timezone (koi permission nahi lagti)
        timezone: { type: String, default: "" },

        // GPS — browser Geolocation API (user permission ke saath)
        latitude: { type: Number, default: null },
        longitude: { type: Number, default: null },
        altitude: { type: Number, default: null },   // sirf GPS wale devices pe aata hai
        accuracy: { type: Number, default: null },

        // IP se mila approx location (ip-api.com)
        city: { type: String, default: "" },
        region: { type: String, default: "" },
        country: { type: String, default: "" },

        // "gps" | "ip" | "none" — data kahan se aaya
        geoSource: { type: String, default: "none" },

        // Extra browser info
        screen: { type: String, default: "" },
        language: { type: String, default: "" },
        page: { type: String, default: "" },

        createdAt: { type: Date, default: Date.now, index: true }
    },
    { versionKey: false }
);

module.exports = mongoose.model("LoginLog", loginLogSchema);
