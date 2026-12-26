using System.Reflection;

namespace LazerImport;

/// Classes and methods of lazer, by name. Whatever isn't there says so: then this lazer is too
/// different, and osu!mate leaves it alone.
internal static class ByName
{
    private const BindingFlags Any = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance | BindingFlags.Static;

    /// A class of the assembly `osu.Game`, `osu.Framework` or `Realm`.
    public static Type Class(string assembly, string name) => Assembly.Load(assembly).GetType(name) ?? throw Gone(name);

    public static Type Game(string name) => Class("osu.Game", $"osu.Game.{name}");

    public static MissingMemberException Gone(string what) => new($"{what} isn't in this lazer any more");

    /// `new type(arguments)`. Optional parameters can be left out.
    public static object New(this Type type, params object?[] arguments)
    {
        foreach (var constructor in type.GetConstructors(Any & ~BindingFlags.Static))
            if (Fit(constructor, arguments) is { } all)
                return constructor.Invoke(all);
        throw Gone($"{type.Name}({Names(arguments)})");
    }

    /// `target.name(arguments)`, or `target.name<of>(arguments)`; `target` is a class for one of its own.
    public static object? Call(this object target, string name, object?[] arguments, Type? of = null)
    {
        var type = target as Type ?? target.GetType();
        foreach (var candidate in type.GetMethods(Any | BindingFlags.FlattenHierarchy).Where(method => method.Name == name))
        {
            if (candidate.GetGenericArguments().Length != (of == null ? 0 : 1)) continue;
            var method = of == null ? candidate : candidate.MakeGenericMethod(of);
            if (Fit(method, arguments) is { } all) return method.Invoke(method.IsStatic ? null : target, all);
        }
        throw Gone($"{type.Name}.{name}({Names(arguments)})");
    }

    /// The value of a property, field or constant.
    public static object? Value(this object target, string name)
    {
        var type = target as Type ?? target.GetType();
        for (var owner = type; owner != null; owner = owner.BaseType)
            switch (owner.GetMember(name, Any | BindingFlags.DeclaredOnly).FirstOrDefault())
            {
                case PropertyInfo property: return property.GetValue(target);
                case FieldInfo { IsLiteral: true } constant: return constant.GetRawConstantValue();
                case FieldInfo field: return field.GetValue(target);
            }
        throw Gone($"{type.Name}.{name}");
    }

    /// The arguments and the values of those left out, if this can be called with them.
    private static object?[]? Fit(MethodBase method, object?[] arguments)
    {
        var parameters = method.GetParameters();
        if (parameters.Length < arguments.Length || !parameters.Skip(arguments.Length).All(left => left.HasDefaultValue)) return null;
        return parameters.Zip(arguments).All(pair => Takes(pair.First.ParameterType, pair.Second))
            ? [.. arguments, .. parameters.Skip(arguments.Length).Select(left => left.DefaultValue)]
            : null;
    }

    private static bool Takes(Type type, object? value) => value == null ? !type.IsValueType || Nullable.GetUnderlyingType(type) != null : type.IsInstanceOfType(value);

    private static string Names(object?[] arguments) => string.Join(", ", arguments.Select(argument => argument?.GetType().Name ?? "null"));
}
