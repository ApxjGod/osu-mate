// osu-mate-reader: what osu!mate can only get at with .NET.
//
//   osu-mate-reader export <client.realm> <file.json>
//       osu!lazer's library as JSON, which src-tauri/src/lazer.rs reads
//   osu-mate-reader skin-resources <osu.Game.Resources.dll> <folder>
//       the pictures and sounds of the skins that come with lazer
//
// While it works it says "progress <what> <done> <of>", in the end "done <how many> …". What goes
// wrong is on the error output as "error <code> <message>", and the exit code isn't 0.

using LazerReader;

try
{
    switch (args)
    {
        case ["export", var database, var file]:
            Say.Done(Library.Export(database, file));
            return 0;
        case ["skin-resources", var assembly, var folder]:
            Say.Done(BuiltInSkins.Unpack(assembly, folder));
            return 0;
        default:
            Console.Error.WriteLine("usage: osu-mate-reader export <client.realm> <file.json> | skin-resources <osu.Game.Resources.dll> <folder>");
            return 2;
    }
}
catch (Exception e)
{
    var (code, exit) = e is Failure known ? (known.Code, known.Code == Failure.TooNew ? 3 : 1) : ("internal", 1);
    Console.Error.WriteLine($"error {code} {e.Message.ReplaceLineEndings(" ")}");
    return exit;
}

internal sealed class Failure(string code, string message) : Exception(message)
{
    public const string Missing = "not-found", TooNew = "unsupported-format", Broken = "open-failed";

    public string Code => code;
}

internal static class Say
{
    public static void Progress(string what, int done, int of) => Console.WriteLine($"progress {what} {done} {of}");

    public static void Done(params int[] counts) => Console.WriteLine($"done {string.Join(' ', counts)}");
}
