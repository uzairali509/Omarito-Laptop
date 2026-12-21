/**
 * Seed initial ranking data for the About page
 * 
 * This script sets the initial ranking values in the database.
 * Rankings should be verified from a reliable source before seeding.
 * 
 * Usage:
 *   node scripts/seedRankings.js
 * 
 * To update rankings later, either:
 *   1. Run this script with updated values
 *   2. POST to /omari-ranking/update endpoint
 */

require("dotenv").config({ path: __dirname + "/../.env" });
const mongoose = require("mongoose");
const Ranking = require("../models/Ranking");

const MONGO_URI = process.env.MONGO_URI;

if (!MONGO_URI) {
    console.error("MONGO_URI not found in .env");
    process.exit(1);
}

// VERIFIED ranking values — REAL data, NOT placeholders anymore:
// Source: Wikipedia "List of most-followed TikTok accounts" top-50 table
// (as of 2026-10-23), live re-verified on 2026-11-10 05:15 UTC via the
// Wikipedia API, and cross-checked against the verified profile snapshot
// captured 2026-11-04 (tiktok.com + Social Blade).
// Note: server boot par rankingService.ensureVerifiedSeed() bhi yehi
// verified values auto-seed karta hai agar DB khali ho.
const VERIFIED_RANKINGS = [
    {
        platform: "tiktok_asia",
        rank: 7,   // #7 among Asian countries in Wikipedia top-50
        source: "provider",
        metadata: {
            followerCount: 59700000,
            notes: "Wikipedia top-50 as of 2026-10-23; live re-verified 2026-11-10"
        }
    },
    {
        platform: "tiktok_world",
        rank: 24,  // #24 in Wikipedia top-50 (59.7M followers listed)
        source: "provider",
        metadata: {
            followerCount: 59700000,
            notes: "Wikipedia top-50 as of 2026-10-23; live re-verified 2026-11-10"
        }
    },
    {
        platform: "tiktok_kazakhstan",
        rank: 1,   // #1 in Kazakhstan (omari.to #24 -> homm9k #34)
        source: "provider",
        metadata: {
            followerCount: 59700000,
            notes: "Wikipedia top-50 as of 2026-10-23; live re-verified 2026-11-10"
        }
    }
];

async function seedRankings() {
    try {
        console.log("Connecting to MongoDB...");
        await mongoose.connect(MONGO_URI);
        console.log("MongoDB connected");

        console.log("\nSeeding rankings...");
        
        for (const ranking of VERIFIED_RANKINGS) {
            const result = await Ranking.findOneAndUpdate(
                { platform: ranking.platform },
                ranking,
                { upsert: true, new: true }
            );
            console.log(`✓ ${ranking.platform}: #${ranking.rank}`);
        }

        console.log("\n✅ VERIFIED rankings seeded successfully (Wikipedia top-50, as of 2026-10-23)");
        console.log("\nRankings live-update khud hote hain:");
        console.log("  - Server /omari-ranking har request par pehle LIVE Wikipedia fetch karta hai");
        console.log("  - Cron har 6h refresh karta hai");
        console.log("\nManual update zaroorat ho to:");
        console.log("  POST http://localhost:3000/omari-ranking/update");
        console.log("  Body: { platform: 'tiktok_world', rank: 24 }");

        process.exit(0);
    } catch (err) {
        console.error("Error seeding rankings:", err);
        process.exit(1);
    }
}

seedRankings();
