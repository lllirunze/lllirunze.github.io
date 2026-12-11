---
title: C# 工程实践：异步编程与 Worker Service
published: 2026-12-11
description: '接续 C# 基础篇，用设备采集场景掌握 async/await、取消、事件、有界队列和可优雅退出的 Worker Service。'
image: '../../assets/images/posts/csharp/c-sharp.webp'
tags: ['c-sharp', 'dotnet', 'back-end']
category: 'Development'
draft: false
lang: 'zh-CN'
---

在[上一篇 C# 基础文章](/posts/csharp-language-fundamentals/)里，我们用设备温度数据练习了类型、属性、空值和 LINQ。真正的采集程序还要长期等待设备响应、处理消息，并在停机时释放资源。本文继续用模拟设备串起 `async/await`、取消、事件、队列和 Worker Service，让这些写法有一个可以运行的落点。

## 用 Task 表示异步操作

`Task` 表示可等待的操作，`Task<T>` 表示完成后得到 `T` 类型结果。它们不等同于线程：等待网络或数据库等 I/O 时，异步代码通常不必让工作线程一直阻塞。

创建控制台项目后，将下面代码替换 `Program.cs`，运行 `dotnet run`：

```bash
dotnet new console -n AsyncLab
cd AsyncLab
```

```csharp
string data = await ReadDeviceAsync("D001", CancellationToken.None);
Console.WriteLine(data);

static async Task<string> ReadDeviceAsync(
    string deviceId,
    CancellationToken cancellationToken)
{
    await Task.Delay(300, cancellationToken); // 模拟等待设备响应
    return $"{deviceId}: 68.5";
}
```

`await` 等待操作完成，并让异常沿调用链传播。异步方法通常以 `Async` 结尾；没有结果时返回 `Task`，有结果时返回 `Task<T>`。普通业务方法应避免 `async void`，因为调用者无法等待它或通过返回任务处理异常。

如果多个设备允许同时读取，可以先发起任务，再统一等待：

```csharp
var ids = new[] { "D001", "D002", "D003" };
var tasks = ids.Select(id => ReadDeviceAsync(id, CancellationToken.None));
string[] results = await Task.WhenAll(tasks);
```

`WhenAll` 不会自动限制并发量。设备协议不允许并行请求时应顺序读取；大量独立请求则要按设备和连接池的容量限流。也不要用 `Task.Run` 包裹本来就支持异步的网络调用。

## 把取消和超时传到最底层

取消是协作式请求，调用链中的方法需要把 `CancellationToken` 继续传给实际的 I/O 操作。下面的五秒等待会在两秒后取消：

```csharp
using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));

try
{
    await Task.Delay(TimeSpan.FromSeconds(5), timeout.Token);
}
catch (OperationCanceledException) when (timeout.IsCancellationRequested)
{
    Console.WriteLine("Reading timed out");
}
```

真实后台服务还会收到主机停止令牌。单次读取既要服从服务停机，又要有自己的超时，可以用 `CancellationTokenSource.CreateLinkedTokenSource` 把两者关联起来。尽量沿调用链使用 `await`，不要随意用 `.Result` 或 `.Wait()` 阻塞等待。

## 接收事件后，尽快交出处理权

委托让方法可以作为值传递。`Action<T>` 没有返回值；`Func<T, TResult>` 有返回值。事件则在委托之上提供发布与订阅关系，适合表达设备状态或读数变化。

```csharp
public sealed class DeviceReceiver
{
    public event EventHandler<ReadingEventArgs>? ReadingReceived;

    public void Publish(double value)
    {
        ReadingReceived?.Invoke(this, new ReadingEventArgs(value));
    }
}

public sealed class ReadingEventArgs(double value) : EventArgs
{
    public double Value { get; } = value;
}
```

订阅者用 `+=` 注册、用 `-=` 取消。普通事件调用是同步的：订阅者处理过慢或抛出异常，会影响发布者。因此，不宜在同步事件处理器里执行长时间数据库写入。若处理速率不同，可以把消息交给有界队列，由独立消费者处理。具体 MQTT 客户端的异步回调签名则要以所用库的版本为准。

## 用 JSON 和 HTTP 接入外部数据

设备消息常用 JSON 负载。`System.Text.Json` 可以序列化数据，但反序列化成功只说明格式可解析，不表示业务字段有效：

```csharp
using System.Text.Json;

var options = new JsonSerializerOptions(JsonSerializerDefaults.Web);
var payload = new Telemetry("D001", 65.8, DateTimeOffset.UtcNow);
string json = JsonSerializer.Serialize(payload, options);

try
{
    Telemetry? reading = JsonSerializer.Deserialize<Telemetry>(json, options);
    if (reading is null || string.IsNullOrWhiteSpace(reading.DeviceId)
        || reading.Temperature is not double value
        || !double.IsFinite(value) || reading.Timestamp == default)
    {
        Console.WriteLine("Invalid telemetry");
    }
}
catch (JsonException ex)
{
    Console.WriteLine($"Invalid JSON: {ex.Message}");
}

public sealed record Telemetry(
    string DeviceId,
    double? Temperature,
    DateTimeOffset Timestamp);
```

上面是一段独立示例；将 `using` 放在文件开头，顶级语句放在类型声明之前。Web 默认选项使用常见的 camelCase 字段名。真实消息还需检查单位、范围、时间戳与来源。

调用 HTTP 服务时，也要传递取消令牌，并及时释放响应对象。下面的方法需要调用方提供已配置好的 `HttpClient` 和真实服务地址：

```csharp
using System.Net.Http.Json;

static async Task<DeviceDto> GetDeviceAsync(
    HttpClient client, string deviceId, CancellationToken ct)
{
    string path = $"api/devices/{Uri.EscapeDataString(deviceId)}";
    using var response = await client.GetAsync(path, ct);
    response.EnsureSuccessStatusCode();

    var dto = await response.Content.ReadFromJsonAsync<DeviceDto>(
        cancellationToken: ct);
    return dto ?? throw new InvalidDataException("Empty device response");
}

public sealed record DeviceDto(string DeviceId, string Name);
```

服务端应用通常通过 `IHttpClientFactory` 管理客户端。`HttpClient` 的复用与单次响应的释放是两件事；数据库连接和文件流也应遵守各自的释放约定。

## 用有界 Channel 承接突发消息

如果设备消息到达速度快于入库速度，无限制地堆积任务会增加内存压力。`Channel<T>` 可以在生产者和消费者之间放一个进程内队列；有界队列达到容量后，写入端等待，从而形成背压。

```csharp
using System.Threading.Channels;

var channel = Channel.CreateBounded<string>(
    new BoundedChannelOptions(100)
    {
        FullMode = BoundedChannelFullMode.Wait,
        SingleReader = true,
        SingleWriter = true
    });

var consumer = ConsumeAsync();
for (int i = 0; i < 5; i++)
{
    await channel.Writer.WriteAsync($"message-{i}");
}
channel.Writer.Complete();
await consumer;

async Task ConsumeAsync()
{
    await foreach (var message in channel.Reader.ReadAllAsync())
    {
        await Task.Delay(100); // 模拟入库
        Console.WriteLine(message);
    }
}
```

这个简化示例只有一个生产者和一个消费者。生产完成后关闭写入端，消费者处理完剩余消息便退出。实际服务还要协调取消与异常，避免一侧失败后另一侧无限等待。`Channel<T>` 不持久化数据；进程崩溃时，未处理消息可能丢失。MQTT 场景仍需单独设计确认、去重、重连和恢复。

## 搭建可停止的 Worker Service

Worker Service 适合长期运行的后台任务。这里用模拟读取器每秒生成一次温度数据，通过依赖注入提供读取器，通过配置控制间隔和报警阈值。

```bash
dotnet new worker -n DeviceWorker
cd DeviceWorker
```

保留模板生成的项目文件和依赖，用下面三个文件替换对应内容。先在 `Program.cs` 注册服务：

```csharp
using DeviceWorker;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

var builder = Host.CreateApplicationBuilder(args);
builder.Services.AddSingleton<IDeviceReader, MockDeviceReader>();
builder.Services.AddHostedService<Worker>();
await builder.Build().RunAsync();
```

新建 `DeviceReader.cs`。接口把采集能力与模拟实现分开，取消令牌一路传到读取操作：

```csharp
namespace DeviceWorker;

public sealed record Telemetry(
    string DeviceId,
    double Temperature,
    DateTimeOffset Timestamp);

public interface IDeviceReader
{
    Task<Telemetry> ReadAsync(CancellationToken ct);
}

public sealed class MockDeviceReader : IDeviceReader
{
    public async Task<Telemetry> ReadAsync(CancellationToken ct)
    {
        await Task.Delay(100, ct);
        return new Telemetry(
            "D001",
            60 + Random.Shared.NextDouble() * 30,
            DateTimeOffset.UtcNow);
    }
}
```

把 `appsettings.json` 改为以下内容。阈值仅用于演示，不代表真实设备的安全设置：

```json
{
  "Device": {
    "PollIntervalMs": 1000,
    "AlarmThreshold": 80
  },
  "Logging": {
    "LogLevel": {
      "Default": "Information",
      "Microsoft.Hosting.Lifetime": "Information"
    }
  }
}
```

最后替换 `Worker.cs`。`BackgroundService` 提供主机的停止令牌；每次读取再设置三秒超时。结构化日志把设备编号等值作为字段传入，而不是先拼接完整字符串。

```csharp
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace DeviceWorker;

public sealed class Worker : BackgroundService
{
    private readonly IDeviceReader _reader;
    private readonly ILogger<Worker> _logger;
    private readonly int _interval;
    private readonly double _threshold;

    public Worker(
        IDeviceReader reader,
        ILogger<Worker> logger,
        IConfiguration config)
    {
        _reader = reader;
        _logger = logger;
        _interval = config.GetValue("Device:PollIntervalMs", 1000);
        _threshold = config.GetValue("Device:AlarmThreshold", 80.0);

        if (_interval <= 0 || !double.IsFinite(_threshold))
            throw new ArgumentException("Invalid device configuration");
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(
            TimeSpan.FromMilliseconds(_interval));

        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                using var timeout = CancellationTokenSource
                    .CreateLinkedTokenSource(stoppingToken);
                timeout.CancelAfter(TimeSpan.FromSeconds(3));

                try
                {
                    var reading = await _reader.ReadAsync(timeout.Token);
                    _logger.LogInformation(
                        "Device {DeviceId} temperature {Temperature:F2} at {Timestamp}",
                        reading.DeviceId, reading.Temperature, reading.Timestamp);

                    if (reading.Temperature >= _threshold)
                        _logger.LogWarning(
                            "Device {DeviceId} exceeds threshold", reading.DeviceId);
                }
                catch (OperationCanceledException)
                    when (!stoppingToken.IsCancellationRequested && timeout.IsCancellationRequested)
                {
                    _logger.LogWarning("Device read timed out");
                }
                catch (IOException ex)
                {
                    _logger.LogWarning(ex, "Device communication failed");
                }
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 主机正在停止
        }
        finally
        {
            _logger.LogInformation("Device worker stopped");
        }
    }
}
```

执行 `dotnet build` 和 `dotnet run`，按 `Ctrl+C` 请求停止。`PeriodicTimer` 不保证硬实时采样；真实服务还要处理断线重连、退避、数据校验和停机排空。单例服务也不能直接长期持有 scoped 数据库服务；若 Worker 需要数据库依赖，应为操作创建作用域。

## 把工程问题放回数据链路

读 .NET 工程代码时，可以沿着“接收 → 校验 → 排队 → 处理 → 停止”的顺序检查：消息是否校验，队列是否有上限，异常是否可见，取消能否传到底层，资源是否释放。理解这些边界后，再学习具体协议和数据库实现会更容易。想看 C# 与 MQTT 客户端如何连接，可以阅读 [MQTT 协议原理与工业物联网中的 .NET 实践](/posts/dotnet-mqtt/)。

## 参考资料

- [Microsoft Learn：异步编程场景](https://learn.microsoft.com/en-us/dotnet/csharp/asynchronous-programming/async-scenarios)
- [Microsoft Learn：Worker Service](https://learn.microsoft.com/en-us/dotnet/core/extensions/workers)
- [Microsoft Learn：依赖注入](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection)
- [Microsoft Learn：System.Threading.Channels](https://learn.microsoft.com/en-us/dotnet/core/extensions/channels)
- [Microsoft Learn：System.Text.Json](https://learn.microsoft.com/en-us/dotnet/standard/serialization/system-text-json/overview)
