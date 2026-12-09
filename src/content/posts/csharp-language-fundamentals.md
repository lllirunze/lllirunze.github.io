---
title: C# 快速入门：从语法到一段可运行的程序
published: 2026-12-09
description: '面向有编程基础的读者，用设备遥测示例掌握 C# 的类型、属性、空值、LINQ 和接口，并运行第一个控制台程序。'
image: '../../assets/images/posts/csharp/c-sharp.webp'
tags: ['c-sharp', 'dotnet', 'back-end']
category: 'Development'
draft: false
lang: 'zh-CN'
---

如果你已经写过 Java 或 Python，学习 C# 不必从每个关键字重新开始。先跑通一个程序，再掌握属性、可空类型和 LINQ 等日常代码里反复出现的写法，就能较快读懂并修改 .NET 项目。本文用设备温度数据贯穿这些概念，最后给出一段可以直接运行的完整示例。

## 先把 C# 程序跑起来

C# 是语言，.NET 提供运行时、类库和开发工具。.NET SDK 中的 `dotnet` 命令负责创建、构建和运行项目；项目的目标框架与依赖通常写在 `.csproj` 文件里。可以把这种关系粗略理解为 Java 与 JDK，但两套生态的工具和运行方式并不完全相同。

安装 [.NET SDK](https://dotnet.microsoft.com/download) 后，在终端执行：

```bash
dotnet --version
dotnet new console -n DeviceLab
cd DeviceLab
dotnet run
```

`dotnet new console` 会创建控制台项目。打开生成的 `Program.cs`，你会看到类似下面的顶级语句：

```csharp
Console.WriteLine("Hello, World!");
```

顶级语句让小程序不用先声明 `Program` 类和 `Main` 方法。一个项目只能有一个包含顶级语句的源文件；下文的短代码块用于分别解释语法，不需要全部粘到同一个文件。

## 用类型和表达式描述数据

C# 是静态类型语言。`var` 让编译器根据右侧表达式推断类型，并不意味着变量可以在运行时随意换成另一种类型。

```csharp
int count = 3;
double temperature = 85.2;
decimal cost = 12.50m;
bool isOnline = true;
string deviceId = "D001";
DateTimeOffset timestamp = DateTimeOffset.UtcNow;

var threshold = 80.0; // 推断为 double
Console.WriteLine($"{deviceId}: {temperature:F1} °C");
```

`double` 常用于测量与计算；需要十进制精度的金额等数据通常考虑 `decimal`。`DateTimeOffset` 同时表示时间和偏移量，记录跨系统时间戳时比缺少偏移信息的值更清楚。`$"..."` 是字符串插值，`F1` 表示按一位小数格式化。

条件和循环与 Java 很接近。C# 的 `switch` 表达式还可以直接计算一个结果：

```csharp
string level = temperature switch
{
    >= 90 => "Critical",
    >= 80 => "Warning",
    _ => "Normal"
};

foreach (var id in new[] { "D001", "D002" })
{
    Console.WriteLine(id);
}
```

这里的 `_` 是兜底分支。`=>` 也用于 Lambda 表达式和简短的方法体，具体含义由所在位置决定。

## 用属性和 record 建模

C# 的属性（property）是读取或设置对象状态的常用入口。以下类型可放在单独的 `.cs` 文件中：

```csharp
public sealed class Device
{
    public string Id { get; }
    public double Temperature { get; private set; }
    public bool IsAlarm => Temperature >= 80;

    public Device(string id)
    {
        Id = id;
    }

    public void UpdateTemperature(double value)
    {
        Temperature = value;
    }
}
```

`Id` 只能在构造时设置；`Temperature` 只能由类内部修改；`IsAlarm` 每次读取时根据温度计算。调用时直接写 `device.Temperature`，不必按 Java Bean 的习惯寻找 `getTemperature()`。

只承载数据的类型可以写成 `record`：

```csharp
public sealed record Reading(
    string DeviceId,
    double? Temperature,
    DateTimeOffset Timestamp);

var reading = new Reading("D001", 72.5, DateTimeOffset.UtcNow);
var changed = reading with { Temperature = 85.0 };
```

`record` 提供基于成员的相等比较；`with` 创建一个修改了指定成员的新对象，但它对嵌套对象做的是浅复制。这里的 `double?` 允许温度缺失，这一点在处理传感器数据时很重要。

## 先处理空值，再做计算

可空引用类型分析开启后，`string?` 表示允许空引用；`double?` 则是可空值类型。编译器会提醒你检查可能为空的值，但编译器警告本身不是运行时校验。

```csharp
string? name = null;
string displayName = name ?? "Unknown";
int? length = name?.Length;

double? temperature = 85.2;
if (temperature is double value)
{
    Console.WriteLine(value);
}
```

`??` 提供默认值，`?.` 在对象为空时停止后续访问，`is double value` 则在确认有值后取出 `double`。不要把缺失的测量值直接替换成 `0`：真实的零值和没有读数代表不同情况。对于 `double`，必要时还要用 `double.IsFinite` 排除 `NaN` 和无穷大。

## 用集合和 LINQ 处理一批数据

`List<T>` 是可变顺序集合，`Dictionary<TKey, TValue>` 按键索引，`HashSet<T>` 适合去重。LINQ（Language Integrated Query，语言集成查询）让你在集合上连续写筛选、排序和投影：

```csharp
var temperatures = new List<double> { 65.0, 88.0, 92.0 };

var alarms = temperatures
    .Where(value => value >= 80)
    .OrderByDescending(value => value)
    .ToList();

bool hasAlarm = temperatures.Any(value => value >= 80);
double average = temperatures.Average();
```

`Where` 筛选，`OrderByDescending` 倒序排序，`Any` 判断是否存在匹配项。许多 LINQ 操作会延迟到枚举时才执行；`ToList()` 则立即生成一个列表。计算 `Average()` 前应确认序列非空，否则会抛出异常。

## 运行一个完整的设备遥测示例

现在用一个接口表达报警规则，用 `record` 表示读数，再把空值检查和集合计算连起来。将下面代码**完整替换**为项目的 `Program.cs` 内容，然后运行 `dotnet run`：

```csharp
var now = DateTimeOffset.UtcNow;
var readings = new List<Reading>
{
    new("D001", 68.5, now),
    new("D002", 86.2, now),
    new("D003", null, now)
};

IAlarmRule rule = new TemperatureAlarmRule(80);
var validTemperatures = new List<double>();

foreach (var reading in readings)
{
    if (reading.Temperature is not double value || !double.IsFinite(value))
    {
        Console.WriteLine($"{reading.DeviceId}: Invalid reading");
        continue;
    }

    validTemperatures.Add(value);

    if (rule.IsAlarm(value))
    {
        Console.WriteLine($"{reading.DeviceId}: Alarm {value:F1} °C");
    }
}

if (validTemperatures.Count > 0)
{
    Console.WriteLine($"Average: {validTemperatures.Average():F2} °C");
}

public sealed record Reading(
    string DeviceId,
    double? Temperature,
    DateTimeOffset Timestamp);

public interface IAlarmRule
{
    bool IsAlarm(double value);
}

public sealed class TemperatureAlarmRule : IAlarmRule
{
    private readonly double _threshold;

    public TemperatureAlarmRule(double threshold)
    {
        _threshold = threshold;
    }

    public bool IsAlarm(double value) => value >= _threshold;
}
```

在使用小数点作为分隔符的区域设置下，输出为：

```text
D002: Alarm 86.2 °C
D003: Invalid reading
Average: 77.35 °C
```

这里的 `IAlarmRule` 是接口，`TemperatureAlarmRule` 是它的实现。调用方只依赖规则的能力；以后增加不同规则时，可以替换实现。`private readonly` 字段在构造后不能再赋值。示例中的 80 °C 只是演示阈值，不代表实际设备的安全设置。

## 下一步怎么学

读项目代码时，可以先认出 `var`、属性、`record`、`?`、`=>` 和 LINQ，再关注项目如何组织依赖与处理异步 I/O。想把这些语法放进实际通信场景，可以继续阅读 [MQTT 协议原理与工业物联网中的 .NET 实践](/posts/dotnet-mqtt/)。

## 参考资料

- [Microsoft Learn：C# 语言参考](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/)
- [Microsoft Learn：可空引用类型](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/nullable-reference-types)
- [Microsoft Learn：LINQ 概览](https://learn.microsoft.com/en-us/dotnet/csharp/linq/)
