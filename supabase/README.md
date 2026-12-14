# Supabase database setup

Every `.sql` file here is run by hand in the **Supabase SQL Editor**, and each one is safe to re-run.
There is no migration tool, so **the order matters**. Several later files replace functions
that earlier files created (the admin overview is rewritten four times), and the version you
apply last is the one that's live.

## Building a database from scratch

Run these in this order. It's the order production was built in, adjusted for each file's
`REQUIRES:` header.

| # | File | What it adds |
|---|------|--------------|
| 1 | `schema.sql` | Core tables: profiles, artists, artworks, collections, orders, RLS |
| 2 | `catalog-columns.sql` | Columns the ingest job writes (source, tags, period, empire…) |
| 3 | `comments.sql` | Per-artwork discussion threads |
| 4 | `seen.sql` | Which works a user has already seen in For You |
| 5 | `migrations-roadmap.sql` | Roles, artist revenue share, admin RLS, artist/platform cut |
| 6 | `canvas-checkout.sql` | Stripe → Printful order lifecycle on `canvas_orders` |
| 7 | `quiz-progress.sql` | Daily quiz streak per account |
| 8 | `admin-dashboard.sql` | `is_admin()`, admin RPCs, user management |
| 9 | `artwork-source-image.sql` | Full-resolution `source_image_url` for prints and downloads |
| 10 | `subscriptions.sql` | Narsil Pro (Apple IAP) entitlements |
| 11 | `quiz-levels.sql` | Quiz points and level ladder (needs 7) |
| 12 | `artist-wiki-columns.sql` | Wikidata/Wikipedia artist columns, `profile_ready` |
| 13 | `fyp-artist-cards.sql` | For You artist cards (needs 12) |
| 14 | `licensed-museums.sql` | Museums whose works may legally be sold as canvas |
| 15 | `artwork-approval.sql` | Approval queue for uploaded artworks |
| 16 | `avatars.sql` | Profile photo storage bucket |
| 17 | `support-inbox.sql` | In-app support threads |
| 18 | `admin-users-enrich.sql` | Richer admin user list (needs 8, 10) |
| 19 | `admin-overview-charts.sql` | Admin overview charts (needs 8, 10) |
| 20 | `admin-exclude-guests.sql` | Overview without guest accounts (needs 18, 19) |
| 21 | `admin-alerts.sql` | Admin alert badges (needs 17, 20) |
| 22 | `support-realtime.sql` | Realtime for support threads (needs 17) |
| 23 | `support-thread-read.sql` | Unread badges for support threads (needs 17) |
| 24 | `quiz-badges.sql` | Seals earned for a perfect topic quiz |
| 25 | `news-posts.sql` | Admin news posts |
| 26 | `quiz-questions.sql` | Shared quiz question bank |
| 27 | `quiz-scores.sql` | Best star rating per topic trial |
| 28 | `profile-onboarding.sql` | Onboarding + preferences on profiles (needs 5, 8) |
| 29 | `daily-quiz.sql` | The shared daily Royal Assessment (needs 26) |
| 30 | `canvas-margin-guard.sql` | Caps artist share at 30% and adds `printful_cost` (needs 6, 8) |
| 31 | `catalog-facets.sql` | `catalog_facets()`: Search filter options across the whole archive |
| 32 | `account-deletion.sql` | Keeps canvas orders (anonymous) when a user deletes their account (needs 6) |
| 33 | `posters.sql` | `product` column (canvas / poster) and the admin order list with it (needs 6, 8) |
| 34 | `telemetry.sql` | Anonymous usage events, error log and `admin_insights()` (needs 8) |
| 35 | `push-notifications.sql` | iPhone push tokens + `register_push_token()` |
| 36 | `search.sql` | Full-text search over descriptions, tags, medium and period |
| 37 | `quiz-halls.sql` | Monthly Hall and Discover Hall rankings (needs 11, 27) |
| 38 | `quiz-engine.sql` | Question styles, generated question pool, daily mix, generator runs (needs 8) |
| 39 | `integrity-guards.sql` | Locks member artwork edits, hides unapproved uploads, caps quiz scores (needs 8, 14, 15, 11, 27) |
| 40 | `feed-batch.sql` | `feed_batch()`: For You pages with the user's unseen works first (needs 2, 4) |
| 41 | `moderation.sql` | App Review 1.2: comment word filter, Report and Block, guests can't post, Admin → Reports (needs 3, 8, 18). Re-running 8 later drops the guest rule — re-run 41 after it |
| 42 | `leaderboard-names.sql` | App Review 5.1.2: Hall boards show "Member", never an email prefix, for members without a name (needs 11, 27, 37). Run this instead of re-running 11 |
| 43 | `hide-wellcome-nonpd.sql` | App Review 5.2.1: hides the 189 Wellcome works whose image is in copyright, CC BY or CC BY-NC (found 2026-12-13). The ingest now takes public-domain images only |
| 44 | `ugc-hardening.sql` | App Review 1.2: comment author name/avatar come from the profile (no spoofing), display names pass the word filter, suspended members' comments and board rows are hidden, blocked members leave your boards (needs 11, 27, 37, 41, 42) |

When you add a file, give it a `REQUIRES:` header and add a row at the bottom of this table.

## One-off data repairs (not part of a fresh setup)

These fixed rows that older versions of the ingest job had already written. A new database
never needs them.

- `fix-museum-sources.sql` fixes museum names and credit lines on rows ingested before July 14, 2026.
- `cleanup-orphan-artists.sql` removes artists left with no artworks after the artist-name cleanup.

## Not applied yet?

To check whether a file is live, look for what it creates. For example, `catalog_facets`
appears under **Database → Functions** once file 31 has been run. The app keeps working
without it, but Search's filter lists only show what has already loaded. Likewise,
`quiz_styles` appears under **Table Editor** once file 38 has run; until then the quiz
simply skips the new question styles and the admin "Question styles" panel shows a
"run supabase/quiz-engine.sql" hint.
