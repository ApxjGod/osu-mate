// osu-mate-import: changes osu!lazer's library with lazer's own code.
//
// It's started from a folder that also has everything of the installed lazer (lazer_import.rs makes
// it), and finds lazer's classes there by name. Nothing here is built against one version of lazer.
//
//   osu-mate-import info                                the .NET and the library format of this lazer
//   osu-mate-import import <data> [--repair] <file>...  adds archives; with --repair it first works out
//                                                       what sets lack that were added without it
//   osu-mate-import collections <data> <list.json>      writes collections
//   osu-mate-import delete <data> <list.json>           deletes sets, as lazer does
// and to try it out:
//   osu-mate-import checkschema <client.realm> <format> as if lazer had this library format
//   osu-mate-import selftest <new folder> <file>        a new library, with the archive added twice
//
// <data> is lazer's data folder, and lazer has to be closed. What it has to say is in lines that begin
// with "@osu-mate ", as JSON. Exit code 1: it failed, 2: no such command, 3: a library of another format.

using System.Reflection;
using System.Text;
using System.Text.Json;
using LazerImport;

Console.OutputEncoding = Encoding.UTF8;
try
{
    switch (args)
    {
        case ["info"]:
            Say(new { schema = Library.Format, runtime = Environment.Version.ToString() });
            break;
        case ["import", var data, .. var files]:
            Import(data, files.Contains("--repair"), files.Where(file => file != "--repair"));
            break;
        case ["collections", var data, var list]:
            using (var library = Library.Open(data))
                foreach (var (wanted, id, created) in library.WriteCollections(Read<List<Collection>>(list)))
                    Say(new { key = wanted.Key, id, created });
            break;
        case ["delete", var data, var list]:
            using (var library = Library.Open(data))
                foreach (var (set, reason) in library.Delete(Read<List<Guid>>(list)))
                    Say(new { set, done = reason == null, reason });
            break;
        case ["checkschema", var file, var format]:
            Library.Check(file, uint.Parse(format));
            break;
        case ["selftest", var data, var file]:
            using (var library = Library.Create(data))
            {
                var (first, second) = (library.Add(file), library.Add(file));
                if (first == null || first != second) throw new Exception($"added as {first}, then as {second}");
            }
            break;
        default:
            Console.Error.WriteLine("see Program.cs for the commands");
            return 2;
    }
    return 0;
}
catch (Exception e)
{
    Say(new { message = Cause(e).Message, at = Cause(e).StackTrace });
    return Cause(e) is OtherFormat ? 3 : 1;
}

static void Import(string data, bool repair, IEnumerable<string> files)
{
    using var library = Library.Open(data);
    if (repair)
    {
        var sets = library.WithoutDetails();
        Say(new { repair = sets.Count });
        foreach (var set in sets) WorkOut(library, set);
    }
    foreach (var file in files)
    {
        Guid? set;
        try
        {
            set = library.Add(file);
        }
        catch (Exception e)
        {
            // the others may be fine
            Say(new { file, ok = false, message = Cause(e).Message });
            continue;
        }
        Say(new { file, ok = true, sets = set is { } id ? new[] { id } : [] });
        if (set is { } added) WorkOut(library, added);
    }
}

// If it can't be done, lazer does it itself some time after it starts.
static void WorkOut(Library library, Guid set)
{
    try
    {
        Say(new { set, processed = true, status = library.WorkOutDetails(set) });
    }
    catch (Exception e)
    {
        Say(new { set, processed = false, message = Cause(e).Message, at = Cause(e).StackTrace });
    }
}

static T Read<T>(string file) => JsonSerializer.Deserialize<T>(File.ReadAllText(file), new JsonSerializerOptions(JsonSerializerDefaults.Web)) ?? throw new InvalidDataException($"{file} is empty");

static void Say(object what) => Console.WriteLine("@osu-mate " + JsonSerializer.Serialize(what));

// what's called by name wraps its exceptions
static Exception Cause(Exception e) => e is TargetInvocationException { InnerException: { } inner } ? Cause(inner) : e;
