using System.Collections;
using System.Reflection;

namespace LazerImport;

/// A collection as osu!mate wants it. `LazerId`: the one of lazer's it went to before.
internal sealed record Collection(string Key, string? LazerId, string Name, List<string> Md5s);

internal sealed class OtherFormat(string message) : Exception(message);

/// lazer's library, opened with lazer's code. What's `dynamic` is an object of lazer's.
internal sealed class Library : IDisposable
{
    private const string FileName = "client.realm";

    private static readonly Type Realm = ByName.Class("Realm", "Realms.Realm");
    private static readonly Type Set = ByName.Game("Beatmaps.BeatmapSetInfo");
    private static readonly Type Access = ByName.Game("Database.RealmAccess");

    private readonly string folder;
    private readonly object storage;
    private readonly object access;
    private readonly object importer;
    private readonly Lazy<Details> details;

    private Library(string folder, bool isNew)
    {
        this.folder = folder;
        storage = ByName.Class("osu.Framework", "osu.Framework.Platform.NativeStorage").New(folder);
        access = Access.New(storage, FileName);
        // on its first start lazer writes down which rulesets there are
        if (isNew) (ByName.Game("Rulesets.RealmRulesetStore").New(access, storage) as IDisposable)?.Dispose();
        importer = ByName.Game("Beatmaps.BeatmapImporter").New(storage, access);
        details = new(() => new Details(folder, storage));
    }

    public static Library Open(string folder)
    {
        // must come first: lazer's code would convert an older library, and put a newer one aside
        Check(Path.Combine(folder, FileName), Format);
        return new Library(folder, isNew: false);
    }

    public static Library Create(string folder)
    {
        if (Directory.CreateDirectory(folder).EnumerateFileSystemInfos().Any()) throw new IOException($"{folder} isn't empty");
        return new Library(folder, isNew: true);
    }

    public void Dispose()
    {
        if (details.IsValueCreated) details.Value.Dispose();
        ((IDisposable)access).Dispose();
    }

    // ── the format ──────────────────────────────────────────────────────────

    /// The library format this lazer has, a number that goes up with each change.
    public static uint Format => Convert.ToUInt32(Access.Value("schema_version"));

    /// Throws if the library in `file` isn't of this format.
    public static void Check(string file, uint format)
    {
        if (!File.Exists(file)) throw new FileNotFoundException($"No lazer database at {file}");
        var found = FormatOf(file);
        if (found < format) throw new OtherFormat($"lazer's database is at schema {found}, this lazer at {format}: start lazer once so it updates its database");
        if (found > format) throw new OtherFormat($"lazer's database is at schema {found}, newer than this lazer's {format}");
    }

    /// Read from a copy. Realm opens any format if it needn't know the classes in it.
    private static ulong FormatOf(string file)
    {
        var copies = Directory.CreateTempSubdirectory("osu-mate-format-");
        try
        {
            var copy = Path.Combine(copies.FullName, FileName);
            File.Copy(file, copy);
            dynamic configuration = ByName.Class("Realm", "Realms.RealmConfiguration").New(copy);
            configuration.IsReadOnly = true;
            configuration.IsDynamic = true;
            using var realm = (IDisposable)Realm.Call("GetInstance", [configuration])!;
            // the number isn't for everyone to see
            return Convert.ToUInt64(realm.Value("SharedRealmHandle")!.Call("GetSchemaVersion", []));
        }
        finally
        {
            Leave(copies);
        }
    }

    private static void Leave(DirectoryInfo folder)
    {
        try { folder.Delete(recursive: true); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { /* still in use; it's a temporary one */ }
    }

    // ── changing it ─────────────────────────────────────────────────────────

    /// Runs `change` as one step, all of it or none.
    private void Write(Action<dynamic> change)
    {
        // it has to be an Action of lazer's Realm, which is only known now
        var typed = GetType().GetMethod(nameof(Typed), BindingFlags.NonPublic | BindingFlags.Static)!.MakeGenericMethod(Realm);
        access.Call("Write", [typed.Invoke(null, [change])]);
    }

    private static Action<TRealm> Typed<TRealm>(Action<dynamic> change) => realm => change(realm!);

    private static List<dynamic> All(object realm, Type type) => [.. ((IEnumerable)realm.Call("All", [], of: type)!).Cast<object>()];

    /// Adds the archive `file`. Returns the set's id, also if lazer has it already; none if there are no
    /// maps in it.
    public Guid? Add(string file)
    {
        // lazer deletes what it has added
        var copies = Directory.CreateTempSubdirectory("osu-mate-import-");
        try
        {
            var copy = Path.Combine(copies.FullName, Path.GetFileName(file));
            File.Copy(file, copy);
            var adding = (Task)importer.Call("Import", [ByName.Game("Database.ImportTask").New(copy), Activator.CreateInstance(ByName.Game("Database.ImportParameters")), CancellationToken.None])!;
            adding.GetAwaiter().GetResult();
            return (Guid?)adding.Value("Result")?.Value("ID");
        }
        finally
        {
            Leave(copies);
        }
    }

    /// Sets that were added, but not finished: no stars, or notes without length and tempo.
    public List<Guid> WithoutDetails()
    {
        var found = new List<Guid>();
        Write(realm =>
        {
            foreach (var set in All(realm, Set))
            {
                if (set.DeletePending) continue;
                foreach (var map in set.Beatmaps)
                    if (map.StarRating < 0 || (map.TotalObjectCount > 0 && map.Length == 0 && map.BPM == 0))
                    {
                        found.Add(set.ID);
                        break;
                    }
            }
        });
        return found;
    }

    /// Does what lazer leaves for later when it adds a set. Returns the set's status.
    public int WorkOutDetails(Guid id)
    {
        var status = 0;
        Write(realm =>
        {
            dynamic set = Find(realm, id) ?? throw new KeyNotFoundException($"lazer has no set {id}");
            details.Value.WorkOut(set);
            status = set.StatusInt;
        });
        return status;
    }

    private static object? Find(object realm, Guid set) => realm.Call("Find", [set], of: Set);

    /// Marks sets as deleted, which is all lazer does itself: it removes them, and files no other set
    /// has, the next time it opens the library. For those it can't it returns the reason.
    public List<(Guid Set, string? Reason)> Delete(List<Guid> sets)
    {
        var done = new List<(Guid, string?)>();
        Write(realm =>
        {
            foreach (var id in sets.Distinct())
            {
                dynamic? set = Find(realm, id);
                string? reason = set == null ? "gone" : set.Protected ? "protected" : set.DeletePending ? "unchanged" : null;
                if (reason == null) set!.DeletePending = true;
                done.Add((id, reason));
            }
        });
        return done;
    }

    /// Writes each collection over the one with its id, or else one with its name, or as a new one.
    public List<(Collection Wanted, Guid Id, bool Created)> WriteCollections(List<Collection> collections)
    {
        var type = ByName.Game("Collections.BeatmapCollection");
        var done = new List<(Collection, Guid, bool)>();
        Write(realm =>
        {
            List<dynamic> all = All(realm, type);
            foreach (var wanted in collections)
            {
                var md5s = wanted.Md5s.Distinct().ToList();
                var known = Guid.TryParse(wanted.LazerId, out var id);
                var one = all.Find(one => known && one.ID == id) ?? all.Find(one => one.Name == wanted.Name);
                var created = one == null;
                if (one == null)
                {
                    one = type.New(wanted.Name, md5s);
                    ((object)realm).Call("Add", [one, false], of: type);
                    all.Add(one);
                }
                else
                {
                    one.Name = wanted.Name;
                    var there = (IList<string>)one.BeatmapMD5Hashes;
                    if (!there.SequenceEqual(md5s))
                    {
                        there.Clear();
                        md5s.ForEach(there.Add);
                    }
                    one.LastModified = DateTimeOffset.Now;
                }
                done.Add((wanted, (Guid)one.ID, created));
            }
        });
        return done;
    }
}
