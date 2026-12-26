using System.Text.Encodings.Web;
using System.Text.Json;
using Realms;

namespace LazerReader;

/// Writes lazer's library as JSON. What's empty is left out.
internal static class Library
{
    /// The JSON's version, for osu!mate to know that it understands it (`FORMAT` in lazer.rs).
    private const int Format = 1;

    /// A value: its name in the JSON and lazer's name for it.
    private readonly record struct Field(string Name, string Property)
    {
        public static implicit operator Field((string Name, string Property) field) => new(field.Name, field.Property);
    }

    private static readonly Field[]
        SetFields =
        [
            ("id", "ID"), ("onlineId", "OnlineID"), ("status", "Status"), ("protected", "Protected"), ("hash", "Hash"),
            ("dateAdded", "DateAdded"), ("dateSubmitted", "DateSubmitted"), ("dateRanked", "DateRanked"),
        ],
        MapFields =
        [
            ("id", "ID"), ("onlineId", "OnlineID"), ("version", "DifficultyName"), ("status", "Status"), ("hash", "Hash"), ("md5", "MD5Hash"),
            ("sr", "StarRating"), ("bpm", "BPM"), ("length", "Length"), ("objects", "TotalObjectCount"), ("endObjects", "EndTimeObjectCount"),
            ("lastPlayed", "LastPlayed"), ("lastUpdate", "LastLocalUpdate"), ("hidden", "Hidden"),
        ],
        RulesetFields = [("ruleset", "ShortName"), ("rulesetId", "OnlineID")],
        DifficultyFields = [("hp", "DrainRate"), ("cs", "CircleSize"), ("od", "OverallDifficulty"), ("ar", "ApproachRate")],
        SongFields =
        [
            ("title", "Title"), ("titleUnicode", "TitleUnicode"), ("artist", "Artist"), ("artistUnicode", "ArtistUnicode"),
            ("source", "Source"), ("tags", "Tags"), ("previewTime", "PreviewTime"), ("audioFile", "AudioFile"), ("bgFile", "BackgroundFile"),
        ],
        CreatorFields = [("creator", "Username"), ("creatorId", "OnlineID")],
        ScoreFields =
        [
            ("id", "ID"), ("onlineId", "OnlineID"), ("date", "Date"), ("legacy", "IsLegacyScore"), ("mods", "Mods"),
            ("totalScore", "TotalScore"), ("accuracy", "Accuracy"), ("maxCombo", "MaxCombo"), ("rank", "Rank"), ("pp", "PP"),
            ("statistics", "Statistics"), ("maximumStatistics", "MaximumStatistics"),
        ],
        PlayedMapFields = [("mapId", "ID"), ("mapMd5", "MD5Hash")],
        PlayerFields = [("user", "Username"), ("userId", "OnlineID")],
        CollectionFields = [("id", "ID"), ("name", "Name"), ("modified", "LastModified")],
        SettingFields = [("ruleset", "RulesetName"), ("variant", "Variant"), ("key", "Key"), ("value", "Value")],
        // the keys are numbers of osu!framework's InputKey, with commas between those pressed together
        BindingFields = [("ruleset", "RulesetName"), ("variant", "Variant"), ("action", "Action"), ("keys", "KeyCombination")],
        SkinFields = [("id", "ID"), ("name", "Name"), ("creator", "Creator"), ("protected", "Protected"), ("instantiationInfo", "InstantiationInfo")];

    /// Returns how many sets, difficulties, scores, collections and skins there are.
    public static int[] Export(string path, string file)
    {
        Say.Progress("copy", 0, 1);
        using var database = Database.Open(path);
        Say.Progress("copy", 1, 1);

        int sets, maps = 0, scores, collections, skins;
        // under its name only once it's whole
        var unfinished = file + ".part";
        using (var stream = File.Create(unfinished))
        using (var json = new Utf8JsonWriter(stream, new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            json.WriteStartObject();
            json.WriteNumber("format", Format);

            sets = WriteAll(json, "sets", database.All("BeatmapSet"), set => maps += WriteSet(json, set));
            scores = WriteAll(json, "scores", database.All("Score"), score => WriteScore(json, score));
            collections = WriteAll(json, "collections", database.All("BeatmapCollection"), collection =>
            {
                Write(json, collection, CollectionFields);
                json.WriteStartArray("md5s");
                foreach (var md5 in collection.Texts("BeatmapMD5Hashes")) json.WriteStringValue(md5);
                json.WriteEndArray();
            });
            skins = WriteAll(json, "skins", database.All("Skin"), skin =>
            {
                Write(json, skin, SkinFields);
                WriteFiles(json, "files", skin.Files());
            });
            // lazer's classes for these begin with Realm, their names in the database don't
            WriteAll(json, "rulesetSettings", database.All("RulesetSetting", "RealmRulesetSetting"), setting => Write(json, setting, SettingFields));
            WriteAll(json, "keyBindings", database.All("KeyBinding", "RealmKeyBinding"), binding => Write(json, binding, BindingFields));

            json.WriteEndObject();
        }
        File.Move(unfinished, file, overwrite: true);
        return [sets, maps, scores, collections, skins];
    }

    private static int WriteAll(Utf8JsonWriter json, string name, List<Entry> entries, Action<Entry> write)
    {
        json.WriteStartArray(name);
        for (var i = 0; i < entries.Count; i++)
        {
            if (i % 250 == 0) Say.Progress(name, i, entries.Count);
            json.WriteStartObject();
            write(entries[i]);
            json.WriteEndObject();
        }
        json.WriteEndArray();
        Say.Progress(name, entries.Count, entries.Count);
        return entries.Count;
    }

    private static int WriteSet(Utf8JsonWriter json, Entry set)
    {
        // .osu files don't care about upper and lower case in names
        var files = new OrderedNames();
        foreach (var (name, hash) in set.Files()) files[name] = hash;

        Write(json, set, SetFields);
        WriteFiles(json, "files", files.All);
        // what a playfield needs: hit sounds, music and the storyboard
        WriteFiles(json, "sounds", files.All.Where(file => Path.GetExtension(file.Name).ToLowerInvariant() is ".wav" or ".ogg" or ".mp3" or ".osb"));

        var count = 0;
        json.WriteStartArray("maps");
        foreach (var map in set.Many("Beatmaps"))
        {
            var song = map.To("Metadata");
            json.WriteStartObject();
            Write(json, map, MapFields);
            Write(json, map.To("Ruleset"), RulesetFields);
            Write(json, map.To("Difficulty"), DifficultyFields);
            Write(json, song, SongFields);
            Write(json, song.To("Author"), CreatorFields);
            if (files[song.Text("AudioFile")] is { } audio) json.WriteString("audio", audio);
            if (files[song.Text("BackgroundFile")] is { } background) json.WriteString("bg", background);
            json.WriteEndObject();
            count++;
        }
        json.WriteEndArray();
        return count;
    }

    private static void WriteScore(Utf8JsonWriter json, Entry score)
    {
        Write(json, score, ScoreFields);
        Write(json, score.To("BeatmapInfo"), PlayedMapFields);
        Write(json, score.To("Ruleset"), [("ruleset", "ShortName")]);
        Write(json, score.To("User"), PlayerFields);
        var replay = score.Files().FirstOrDefault(file => file.Name.EndsWith(".osr", StringComparison.OrdinalIgnoreCase)).Hash;
        if (replay != null) json.WriteString("replay", replay);
    }

    /// As [name, hash] pairs.
    private static void WriteFiles(Utf8JsonWriter json, string name, IEnumerable<(string Name, string Hash)> files)
    {
        json.WriteStartArray(name);
        foreach (var file in files)
        {
            json.WriteStartArray();
            json.WriteStringValue(file.Name);
            json.WriteStringValue(file.Hash);
            json.WriteEndArray();
        }
        json.WriteEndArray();
    }

    private static void Write(Utf8JsonWriter json, Entry entry, Field[] fields)
    {
        foreach (var (name, property) in fields)
        {
            var value = entry[property];
            switch (value.Type)
            {
                case RealmValueType.String: json.WriteString(name, value.AsString()); break;
                case RealmValueType.Guid: json.WriteString(name, value.AsGuid()); break;
                case RealmValueType.Bool: json.WriteBoolean(name, value.AsBool()); break;
                case RealmValueType.Int: json.WriteNumber(name, value.AsInt64()); break;
                case RealmValueType.Date: json.WriteNumber(name, value.AsDate().ToUnixTimeMilliseconds()); break;
                case RealmValueType.Float when float.IsFinite(value.AsFloat()): json.WriteNumber(name, Math.Round((double)value.AsFloat(), 4)); break;
                case RealmValueType.Double when double.IsFinite(value.AsDouble()): json.WriteNumber(name, Math.Round(value.AsDouble(), 4)); break;
            }
        }
    }

    /// A set's files by name, in the order lazer has them.
    private sealed class OrderedNames
    {
        private readonly List<(string Name, string Hash)> all = [];
        private readonly Dictionary<string, int> places = new(StringComparer.OrdinalIgnoreCase);

        public IEnumerable<(string Name, string Hash)> All => all;

        public string? this[string? name]
        {
            get => name != null && places.TryGetValue(name.Replace('\\', '/').Trim(), out var place) ? all[place].Hash : null;
            set
            {
                if (places.TryGetValue(name!, out var place)) all[place] = (all[place].Name, value!);
                else
                {
                    places[name!] = all.Count;
                    all.Add((name!, value!));
                }
            }
        }
    }
}
