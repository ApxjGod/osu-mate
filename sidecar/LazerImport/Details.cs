using System.Reflection;

namespace LazerImport;

/// What lazer works out about a set after adding it: its status at osu!, and stars, length and tempo of
/// each difficulty. Nothing is looked up on the internet for it.
internal sealed class Details : IDisposable
{
    private readonly string folder;
    private readonly object? known;
    private readonly dynamic lookup;

    public Details(string folder, object storage)
    {
        this.folder = folder;
        // for reading .osu files lazer has to know where the rulesets are
        var rulesets = ByName.Game("Rulesets.AssemblyRulesetStore").New(AppContext.BaseDirectory);
        ByName.Game("Beatmaps.Formats.LegacyBeatmapDecoder").Call("RegisterDependencies", [rulesets]);

        // lazer asks osu!, then what it has stored of osu!'s data. Here nobody answers for osu!
        var nobody = Nobody.As(ByName.Game("Beatmaps.IOnlineBeatmapMetadataSource"));
        known = HasRecentData ? ByName.Game("Beatmaps.LocalCachedBeatmapMetadataSource").New(storage) : null;
        lookup = ByName.Game("Beatmaps.BeatmapUpdaterMetadataLookup").New(nobody, known ?? nobody);
    }

    /// lazer would download the data again when it's a month old. That's for lazer to do.
    private bool HasRecentData => File.GetLastWriteTimeUtc(Path.Combine(folder, "online.db")) > DateTime.UtcNow.AddMonths(-1).AddDays(1);

    /// `set` has to be one that may be written to right now.
    public void WorkOut(dynamic set)
    {
        lookup.Update(set, false);
        foreach (var map in set.Beatmaps)
        {
            string hash = map.Hash;
            // read from the file on its own: `map` is in the library, and lazer's code changes what it works with
            dynamic working = ByName.Game("Beatmaps.FlatWorkingBeatmap").New(Path.Combine(folder, "files", hash[..1], hash[..2], hash));
            dynamic beatmap = working.Beatmap;
            dynamic ruleset = beatmap.BeatmapInfo.Ruleset.CreateInstance();
            dynamic calculator = ((object)ruleset).Call("CreateDifficultyCalculator", [working])!;
            map.StarRating = (double)((object)calculator).Call("Calculate", [CancellationToken.None])!.Value("StarRating")!;
            ByName.Game("Beatmaps.BeatmapInfoExtensions").Call("UpdateStatisticsFromBeatmap", [map, beatmap]);
        }
    }

    public void Dispose()
    {
        (lookup as IDisposable)?.Dispose();
        (known as IDisposable)?.Dispose();
    }
}

/// Stands for any interface, and says no or nothing to everything.
public class Nobody : DispatchProxy
{
    public static object As(Type type) => Create(type, typeof(Nobody));

    protected override object? Invoke(MethodInfo? method, object?[]? arguments) =>
        method?.ReturnType is { IsValueType: true } type && type != typeof(void) ? Activator.CreateInstance(type) : null;
}
