using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;

namespace LazerReader;

/// lazer's own skins aren't in its database. Their pictures and sounds are resources inside
/// osu.Game.Resources.dll. They are read from the file as it is: loading the assembly would need the
/// .NET version it was made for.
internal static class BuiltInSkins
{
    /// Resources that begin with this belong to a skin (osu!mate's name for it), if they're `Wanted`.
    private sealed record Source(string Prefix, string Skin, Func<string, bool> Wanted);

    /// The first one that fits counts.
    private static readonly Source[] Sources =
    [
        new("Skins.Legacy.", "classic", _ => true),
        new("Skins.Retro.", "retro", _ => true),
        new("Samples.Gameplay.ArgonPro.", "argon-pro", IsHitSound),
        new("Samples.Gameplay.Argon.", "argon", name => name.StartsWith("taiko-") || IsHitSound(name)),
        new("Samples.Gameplay.", "triangles", IsHitSound),
        new("Textures.Gameplay.osu.", "triangles", _ => true),
        new("Textures.Gameplay.taiko.", "triangles", _ => true),
        new("Textures.Gameplay.catch.", "triangles", _ => true),
        new("Textures.Cursor.", "triangles", name => name == "cursortrail.png"),
    ];

    /// A note's, a spinner's or a banana's; there are sounds for much more.
    private static bool IsHitSound(string name)
    {
        string[] beginnings = ["normal-", "soft-", "drum-", "spinnerspin.", "spinnerbonus", "catch-banana.", "metronomelow."];
        return beginnings.Any(name.StartsWith);
    }

    /// Writes them to a folder for each skin and returns how many there were.
    public static int Unpack(string assembly, string folder)
    {
        const string root = "osu.Game.Resources.";
        if (!File.Exists(assembly)) throw new Failure(Failure.Missing, $"No file at {assembly}");
        using var file = new PEReader(File.OpenRead(assembly));
        if (file.PEHeaders.CorHeader is not { } header) throw new Failure("bad-dll", "Not a .NET assembly");
        var resources = file.GetSectionData(header.ResourcesDirectory.RelativeVirtualAddress);
        var metadata = file.GetMetadataReader();

        var count = 0;
        foreach (var resource in metadata.ManifestResources.Select(metadata.GetManifestResource))
        {
            var fullName = metadata.GetString(resource.Name);
            // one with an implementation is in another file
            if (!resource.Implementation.IsNil || !fullName.StartsWith(root, StringComparison.Ordinal)) continue;
            var name = fullName[root.Length..];
            if (Sources.FirstOrDefault(source => name.StartsWith(source.Prefix, StringComparison.Ordinal)) is not { } source) continue;
            name = name[source.Prefix.Length..];
            if (name.Length == 0 || name != Path.GetFileName(name) || !source.Wanted(name)) continue;

            // its length comes first
            var start = (int)resource.Offset;
            var length = resources.GetReader(start, sizeof(int)).ReadInt32();
            var target = Directory.CreateDirectory(Path.Combine(folder, source.Skin));
            File.WriteAllBytes(Path.Combine(target.FullName, name), resources.GetContent(start + sizeof(int), length).ToArray());
            count++;
        }
        return count;
    }
}
