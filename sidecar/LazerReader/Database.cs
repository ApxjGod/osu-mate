using Realms;

namespace LazerReader;

/// lazer's database as it is this moment. It's a copy that is opened, and only for reading: lazer can
/// go on using its own, and nothing done here can reach it.
internal sealed class Database : IDisposable
{
    private readonly DirectoryInfo folder;
    private readonly Realm realm;

    private Database(DirectoryInfo folder, Realm realm) => (this.folder, this.realm) = (folder, realm);

    public static Database Open(string path)
    {
        if (!File.Exists(path)) throw new Failure(Failure.Missing, $"No database at {path}");

        // lazer may be writing during the copy, which then can't be opened: the next one can
        for (var attemptsLeft = 2; ; attemptsLeft--)
        {
            var folder = Directory.CreateTempSubdirectory("osu-mate-reader-");
            try
            {
                var copy = Path.Combine(folder.FullName, "client.realm");
                using (var from = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var to = File.Create(copy))
                    from.CopyTo(to);
                // dynamic: no need to know lazer's classes, so it can change them
                return new Database(folder, Realm.GetInstance(new RealmConfiguration(copy) { IsDynamic = true, IsReadOnly = true }));
            }
            catch (Exception e)
            {
                Remove(folder);
                string[] ofNewerFormat = ["file format", "upgrade", "history type"];
                if (ofNewerFormat.Any(sign => e.Message.Contains(sign, StringComparison.OrdinalIgnoreCase)))
                    throw new Failure(Failure.TooNew, "This osu!lazer version uses a newer database format than osu!mate understands. Update osu!mate.");
                if (attemptsLeft == 0) throw new Failure(Failure.Broken, e.Message);
                Thread.Sleep(500);
            }
        }
    }

    /// All of a class that aren't about to be deleted; none if there's no class of any of these names.
    public List<Entry> All(params string[] names)
    {
        var name = names.FirstOrDefault(name => realm.Schema.TryFindObjectSchema(name, out _));
        return name == null ? [] : [.. realm.DynamicApi.All(name).AsEnumerable().Select(entry => new Entry(entry)).Where(entry => !entry.Is("DeletePending"))];
    }

    public void Dispose()
    {
        realm.Dispose();
        Remove(folder);
    }

    private static void Remove(DirectoryInfo folder)
    {
        try { folder.Delete(recursive: true); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { /* Windows clears up its temporary files */ }
    }
}

/// Something in the database. A property that isn't there, or isn't what it was, is as good as empty,
/// so a change in lazer costs one value instead of the library.
internal readonly struct Entry(IRealmObjectBase? entry)
{
    public RealmValue this[string property] => Get(property, RealmValue.Null, (api, name) => api.Get<RealmValue>(name));

    public string? Text(string property) => this[property] is { Type: RealmValueType.String } text ? text.AsString() : null;

    public bool Is(string property) => this[property] is { Type: RealmValueType.Bool } value && value.AsBool();

    /// The entry a property points to.
    public Entry To(string property) => new(Get(property, null, (api, name) => api.Get<IRealmObjectBase?>(name)));

    public IEnumerable<Entry> Many(string property) =>
        Get<IEnumerable<IRealmObjectBase>>(property, [], (api, name) => api.GetList<IRealmObjectBase>(name), (api, name) => api.GetList<IEmbeddedObject>(name)).Select(one => new Entry(one));

    public IEnumerable<string> Texts(string property) => Get<IEnumerable<string?>>(property, [], (api, name) => api.GetList<string?>(name)).OfType<string>();

    /// Its files: the name in the set or skin, and the hash lazer keeps the content under.
    public IEnumerable<(string Name, string Hash)> Files()
    {
        foreach (var usage in Many("Files"))
            if (usage.Text("Filename") is { } name && usage.To("File").Text("Hash") is { } hash)
                yield return (name.Replace('\\', '/').Trim(), hash);
    }

    /// The first of `ways` that works.
    private T Get<T>(string property, T nothing, params Func<DynamicObjectApi, string, T>[] ways)
    {
        if (entry?.ObjectSchema?.TryFindProperty(property, out _) != true) return nothing;
        foreach (var way in ways)
        {
            try { return way(entry.DynamicApi, property); }
            catch (Exception e) when (e is not OutOfMemoryException) { /* of another type */ }
        }
        return nothing;
    }
}
