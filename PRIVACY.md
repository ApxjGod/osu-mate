# osu!mate privacy

osu!mate stores its library index, play history, collections, settings, and encrypted osu! tokens locally on your PC. It does not send library contents, local scores, replays, collections, or analytics to an osu!mate server. Cloud sync is not available.

When you choose to use online features:

- **Sign-in:** osu!mate opens osu!'s sign-in page. Its Cloudflare OAuth Worker receives the authorization code and handles token exchange or refresh. Your password is entered only on osu!. Profile and score data is requested from osu! directly.
- **Beatmaps:** searches and downloads go to the community mirror selected by the app. Those services receive the requests needed to find or download the set.
- **Skins:** the app requests the public skin catalog and preview images from osuskins.org. Download links open the creator's page.
- **PP Maps:** map data is read from osu! PP Calculator's public catalog.
- **Updates:** the app checks this GitHub repository for signed releases. GitHub receives the normal request metadata for that check and the download.
- **Discord presence:** if enabled, osu!mate sends the current song, map cover URL, and live play details to the local Discord client. The waveform visualizer is not sent to Discord.

You can turn online features off in Settings. That signs out of osu! and stops online searches, downloads, and sign-in requests. Your local library and scores remain on this PC.
