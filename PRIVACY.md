# osu!mate privacy

osu!mate stores its library index, play history, collections, settings, and encrypted osu! tokens locally on your PC. It does not send library contents, local scores, replays, collections, or analytics to an osu!mate server. Cloud sync is not available.

When you choose to use online features:

- **Sign-in:** osu!mate opens osu!'s sign-in page. Its Cloudflare OAuth Worker receives the authorization code and handles token exchange or refresh. Your password is entered only on osu!. Profile and score data is requested from osu! directly.
- **Beatmaps:** searches and downloads go to the community mirror selected by the app. Those services receive the requests needed to find or download the set.
- **Skins:** the app requests the public skin catalogs and preview images of osuskins.org, compendium.skinship.xyz and osuskins.net (which gets your search words), and playfield previews from osuskins.org. In osu!taiko, osu!catch and osu!mania it reads the pieces for a preview out of the skin's file, at the file host linked on its osuskins.org page, for the skins you scroll to or open. Adding a skin downloads it from that host; other skins open their page in your browser.
- **PP Maps and suggestions:** the list of ranked maps is read from osu! PP Calculator's public catalog, at most once a day per game mode, also in the background after the app starts. Suggestions are worked out on your PC. Maps rated for practice are downloaded from the community mirrors.
- **Friends, mappers and scouting:** the players you add or look up are requested from osu! with your own login. The names you add stay on your PC.
- **Twitch song requests:** if enabled, the app reads the public chat of the channel you enter, without a Twitch login. It never writes in the chat.
- **Discord posts:** if you add a webhook, new top plays, down to the place you set, are posted to that Discord channel automatically. The webhook address is stored on your PC.
- **Phone page:** if enabled, devices in your home network that have the link can see your session, last play and play-later list. It is not reachable from the internet through osu!mate, and it is off again when the app closes.
- **Updates:** the app checks this GitHub repository for signed releases. GitHub receives the normal request metadata for that check and the download.
- **Discord presence:** if enabled, osu!mate sends the current song, map cover URL, and live play details to the local Discord client. The waveform visualizer is not sent to Discord.

You can turn online features off in Settings. That signs out of osu! and stops online searches, downloads, and sign-in requests. Your local library and scores remain on this PC.
