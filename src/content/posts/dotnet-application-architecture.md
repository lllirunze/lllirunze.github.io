---
title: .NET 技术体系与应用工程架构
published: 2026-12-12
description: '面向有 Java、Python 经验的工程师，借工业遥测示例理解 ASP.NET Core、EF Core、Worker Service 的分层、启动与部署。'
image: '../../assets/images/posts/dotnet/dotnet-cover.webp'
tags: ['dotnet', 'c-sharp', 'back-end', 'iot']
category: 'Development'
draft: false
lang: 'zh-CN'
---

在学习了 [C# 语言基础](/posts/csharp-language-fundamentals/)与[异步编程和 Worker Service](/posts/csharp-engineering-and-async/)之后，接下来的问题不再是如何编写一个类或一个方法，而是如何将这些代码组织成能够独立启动、处理请求、连接数据库、持续采集设备数据并最终部署的应用系统。

.NET 提供的正是这套应用开发基础设施。它不是某一种固定的软件架构，而是由运行时、基础类库、开发工具、应用框架及第三方生态共同组成的平台。本文以一个简化的工业设备遥测系统贯穿各个章节，建立从项目结构到实际运行的工程认知，并提供可直接参考的代码模板。

## 1. .NET 技术体系与运行原理

### 1.1 核心组成

| 组件 | 职责 | Java 生态中的近似对应 |
| --- | --- | --- |
| C# | 编程语言 | Java |
| CLR / CoreCLR | 托管代码运行、垃圾回收、异常处理 | JVM |
| CIL | 中间指令表示 | Java Bytecode |
| BCL | 集合、IO、网络、字符串等基础类库 | Java 标准类库 |
| .NET SDK | 编译、构建、测试与发布工具 | JDK + 构建工具 |
| MSBuild | 工程构建系统 | Maven / Gradle 的构建能力 |
| NuGet | 软件包管理及分发机制 | Maven 依赖管理及 Maven Central |
| ASP.NET Core | HTTP 服务和 Web 应用框架 | Spring Boot / Spring MVC（近似） |
| EF Core | 对象关系映射及数据访问 | Hibernate / JPA（近似） |
| Worker Service | 长时间运行的后台服务模板 | Spring Boot 非 Web 服务 / 后台任务 |

这些对应关系用于建立直觉，并不表示两套技术完全等价。

通常，Roslyn 编译器将 C# 源代码编译成包含 CIL 与元数据的程序集（例如 `.dll`）。应用启动时，CLR 加载程序集，由 JIT 将需要执行的方法编译为本机机器码，并负责垃圾回收及运行时类型检查。特定部署场景也可以选择 Native AOT 等预编译方式，但并不是普通 Web API 的必需选项。

现代 .NET 支持 Windows、Linux 和 macOS。历史上的 .NET Framework 是另一套主要面向 Windows 的产品；从 .NET Core 3.1 发展到 .NET 5 及后续版本后，现代平台统一使用 .NET 命名。遇到老项目时，应首先区分目标框架，不能把 `.NET Framework 4.x` 与 `.NET 8/10` 当成同一种运行环境。

![.NET 中 C#、应用框架、基础类库、CLR 与操作系统的分层关系]()

### 1.2 SDK、Runtime 与目标框架

```powershell
dotnet --version
dotnet --info
dotnet --list-sdks
dotnet --list-runtimes
```

SDK 用于开发与构建，Runtime 用于运行已经构建好的应用。ASP.NET Core 应用采用依赖框架的部署方式时，服务器还需要相应的 ASP.NET Core Runtime。

项目的目标框架由 `.csproj` 决定，例如 `net10.0` 或 `net8.0`；`global.json` 则可以约束 CLI 选择哪个 SDK。两者不能混为一谈。公司已有工程应遵循其实际版本，而不是随意升级。本文采用 .NET 10，是为了统一示例；.NET 8 的代码迁移主要注意 SDK、NuGet 主版本及生命周期差异。2026 年 12 月时 .NET 8 已结束官方支持，维护旧项目应另行规划受控升级，不应自行改变生产环境。

## 2. 项目结构与 .NET CLI

### 2.1 项目和解决方案

`.csproj` 是一个项目的构建描述文件；`.sln` 或 `.slnx` 是组织多个项目的解决方案。一个解决方案可以包含多个类库及可执行应用，但不是每个项目都能单独运行。

以下是贯穿本文的工程布局，后文将补齐所有必要的业务代码：

```text
IndustrialIoT/
├── IndustrialIoT.sln
└── src/
    ├── IndustrialIoT.Domain/
    │   └── Entities/Telemetry.cs
    ├── IndustrialIoT.Application/
    │   └── TelemetryService.cs
    ├── IndustrialIoT.Infrastructure/
    │   ├── Persistence/TelemetryDbContext.cs
    │   ├── Persistence/EfTelemetryRepository.cs
    │   ├── Migrations/                  # 由 EF 工具生成
    │   └── DependencyInjection.cs
    ├── IndustrialIoT.Api/
    │   ├── Controllers/TelemetryController.cs
    │   ├── Program.cs
    │   └── appsettings.json
    └── IndustrialIoT.Worker/
        ├── TelemetryWorker.cs
        ├── Program.cs
        └── appsettings.json
```

以 API 的 `.csproj` 为例，核心内容如下（实际文件还包含第 10 节安装的 NuGet 依赖）：

```xml
<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <ProjectReference Include="../IndustrialIoT.Application/IndustrialIoT.Application.csproj" />
    <ProjectReference Include="../IndustrialIoT.Infrastructure/IndustrialIoT.Infrastructure.csproj" />
  </ItemGroup>
</Project>
```

`Microsoft.NET.Sdk.Web` 提供 Web 工程所需的构建约定；普通类库使用 `Microsoft.NET.Sdk`，Worker 模板使用 `Microsoft.NET.Sdk.Worker`。`ProjectReference` 指向同一代码仓库中的项目，`PackageReference` 指向 NuGet 软件包。

### 2.2 常用命令速查

| 命令 | 用途 |
| --- | --- |
| `dotnet new list` | 查询可用的项目模板 |
| `dotnet new console` | 创建控制台程序 |
| `dotnet new webapi --use-controllers` | 创建 Controller 风格的 Web API |
| `dotnet new classlib` | 创建类库 |
| `dotnet new worker` | 创建后台服务 |
| `dotnet sln add <project>` | 将项目加入解决方案 |
| `dotnet add <project> reference <other-project>` | 添加项目引用 |
| `dotnet add <project> package <package>` | 添加 NuGet 包 |
| `dotnet restore` | 还原 NuGet 依赖 |
| `dotnet build` | 编译项目或解决方案 |
| `dotnet run --project <project>` | 构建并运行指定应用 |
| `dotnet watch --project <project>` | 开发期间监视代码变动 |
| `dotnet test` | 运行测试项目 |
| `dotnet publish -c Release` | 生成部署产物 |
| `dotnet clean` | 清理构建产物 |

`dotnet build` 通常会自动还原依赖；离线内网环境则需要预先配置可访问的 NuGet 源。解决方案包含多个启动项目时，运行和发布命令应明确指定 API 或 Worker。

.NET 10 的 `dotnet new sln` 默认生成 `.slnx` 文件。为兼容较早的团队工具，本文显式使用 `dotnet new sln --format sln`。使用 .NET 8 SDK 时直接执行 `dotnet new sln` 即可，不需要该选项。

## 3. ASP.NET Core 应用架构

ASP.NET Core 负责接收 HTTP 请求、匹配路由、绑定请求参数、执行业务代码，并将返回值转换成 HTTP 响应。Kestrel 是其常用 HTTP 服务器，可以直接提供服务，也可以置于 Nginx、IIS 或其他反向代理之后。

典型请求路径可以描述为：HTTP 客户端进入 Kestrel，经过中间件管道及路由匹配，到达 Controller 或 Minimal API 端点，再通过业务服务与数据访问组件完成操作，最后返回 JSON 响应。

| 模块 | 主要职责 |
| --- | --- |
| Controller / Endpoint | HTTP 协议、参数校验、状态码、调用业务服务 |
| Service | 业务规则、业务流程与用例编排 |
| Repository / DbContext | 数据查询、写入及持久化 |
| DTO | 接口传输数据，与数据库实体相隔离 |
| Middleware | 异常、日志、认证、授权等横切逻辑 |

Controller 是一种组织 API 的方式，Minimal API 则直接通过 `MapGet`、`MapPost` 等方法注册端点。本文选择 Controller 形式，因为它与 Java Spring MVC 的阅读习惯接近，也更适合展示工程分层。两种方式可以共存。

## 4. 应用启动与生命周期

### 4.1 Program.cs 是什么

Java Spring Boot 通常从 `SpringApplication.run()` 启动应用。在 ASP.NET Core 中，`Program.cs` 是组装整个系统的入口。

下面是独立的最小 Web 服务示例，用于说明启动结构；完整工程的 Program.cs 在第 10 节给出。

```csharp
var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllers();
builder.Services.AddProblemDetails();

var app = builder.Build();

app.UseExceptionHandler();
app.MapControllers();
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));

app.Run();
```

可以将启动过程理解为三个阶段：

1. **注册阶段**：`CreateBuilder` 准备配置、日志、DI、Host 等基础设施，`builder.Services` 注册业务组件。
2. **构建阶段**：`Build()` 创建应用及服务提供者。随后配置中间件与 HTTP 端点。
3. **运行阶段**：`Run()` 启动 Host，开始接受 HTTP 请求，并等待应用停止信号；关闭时 Host 协调后台服务及资源释放。

常见的 `AddXxx` 用于注册服务，`UseXxx` 通常用于加入 HTTP 中间件，`MapXxx` 用于映射端点。它们并不总能相互替代。

### 4.2 Generic Host

Generic Host 是 .NET 通用宿主基础设施，负责服务容器、配置、日志、后台任务与生命周期。Worker Service 没有 HTTP 服务器也可以使用相同的基础设施：

```csharp
var builder = Host.CreateApplicationBuilder(args);
// builder.Services.AddHostedService<YourWorker>();
using var host = builder.Build();
await host.RunAsync();
```

`IHostApplicationLifetime` 提供 `ApplicationStarted`、`ApplicationStopping` 和 `ApplicationStopped` 等通知。实际业务代码不需要自己维护主线程死循环。

## 5. 依赖注入与服务生命周期

依赖注入（Dependency Injection，DI）负责创建对象并装配其依赖。例如 Controller 需要 `TelemetryService`，而 `TelemetryService` 又需要数据仓储。应用只需在启动时建立注册关系，容器负责构造这些对象。

```csharp
builder.Services.AddScoped<ITelemetryRepository, EfTelemetryRepository>();
builder.Services.AddScoped<TelemetryService>();
```

上述类型将在完整工程中实现。使用构造函数声明依赖，而不是在业务代码中 `new EfTelemetryRepository()`，这样便于替换实现和编写测试。

| 生命周期 | 创建与复用规则 | 常见用途 |
| --- | --- | --- |
| Transient | 每次从容器解析时创建 | 轻量、无状态组件 |
| Scoped | 每个 DI Scope 内复用，Web 中通常为单次 HTTP 请求 | DbContext、数据仓储、业务服务 |
| Singleton | 单个根容器内复用同一实例 | 线程安全的共享缓存、长期连接管理器 |

对应的注册 API 为 `AddTransient<T>()`、`AddScoped<T>()` 和 `AddSingleton<T>()`。

应特别注意：`AddHostedService<T>()` 注册的 Hosted Service 是单例生命周期；不能直接在其构造函数中注入 Scoped 的 `DbContext` 或仓储。应在每轮采集或每批消息处理中使用 `IServiceScopeFactory.CreateAsyncScope()` 创建作用域，再解析业务服务，完成后释放作用域。

`DbContext` 不支持在多个线程上并发执行操作；不要将其定义为静态成员，也不要把它放进 Singleton 长期复用。

## 6. 配置管理与日志系统

### 6.1 appsettings.json

常见配置文件如下：

```json
{
  "ConnectionStrings": {
    "IndustrialDb": ""
  },
  "Telemetry": {
    "DeviceId": "SIM-001",
    "IntervalSeconds": 5
  },
  "Logging": {
    "LogLevel": {
      "Default": "Information",
      "Microsoft.AspNetCore": "Warning",
      "Microsoft.EntityFrameworkCore.Database.Command": "Warning"
    }
  }
}
```

默认 Host 会合并多种配置源。对于常见的应用配置，通常后加载的同名键覆盖前面的值：`appsettings.json`、`appsettings.{Environment}.json`、Development 环境的 User Secrets、环境变量、命令行参数。不同 Host 或自定义配置源可能改变顺序。

```csharp
string? connectionString = builder.Configuration.GetConnectionString("IndustrialDb");
int interval = builder.Configuration.GetValue<int>("Telemetry:IntervalSeconds", 5);
```

环境变量使用双下划线表示层级。例如 PowerShell 中：

```powershell
$env:ConnectionStrings__IndustrialDb = 'Host=localhost;Port=5432;Database=dotnet_lab;Username=postgres;Password=YOUR_LOCAL_PASSWORD'
$env:Telemetry__IntervalSeconds = '5'
```

环境变量按进程继承，两个独立的终端需要分别配置。数据库密码、MQTT 凭据及 API Token 不应提交到 Git；开发时可使用 User Secrets 或环境变量，生产环境使用受控的凭据管理机制。

### 6.2 Options Pattern

当配置项变多时，可以使用强类型配置对象，避免在各个类中散布字符串键。

```csharp
public sealed class TelemetryOptions
{
    public string DeviceId { get; set; } = "SIM-001";
    public int IntervalSeconds { get; set; } = 5;
}
```

注册方式如下（完整代码见第 10 节）：

```csharp
builder.Services.AddOptions<TelemetryOptions>()
    .Bind(builder.Configuration.GetSection("Telemetry"))
    .Validate(o => !string.IsNullOrWhiteSpace(o.DeviceId)
        && o.DeviceId.Length <= 64
        && o.IntervalSeconds >= 1, "Invalid telemetry options")
    .ValidateOnStart();
```

业务组件可注入 `IOptions<TelemetryOptions>` 获取配置；需要运行时感知变更时，根据生命周期选择 `IOptionsMonitor<T>` 或 `IOptionsSnapshot<T>`。

### 6.3 结构化日志

使用框架提供的 `ILogger<T>`，不要只依赖 `Console.WriteLine`。

```csharp
logger.LogInformation(
    "Device {DeviceId} produced temperature {Temperature}",
    deviceId, temperature);

logger.LogWarning("Device {DeviceId} is disconnected", deviceId);
// 在 catch 块中使用 logger.LogError(ex, "Operation failed");
```

结构化日志可以将 `DeviceId` 等值作为独立属性交给日志提供程序，便于按设备号、任务号或消息 ID 查询。常用级别为 Trace、Debug、Information、Warning、Error 和 Critical。高频遥测数据不宜每条都写入 Information 日志；生产环境需要适当采样与脱敏。

## 7. Web API 与中间件

### 7.1 HTTP 接口

以设备遥测系统为例，API 可以提供如下接口：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/telemetry/{id}` | 查询单条记录 |
| GET | `/api/telemetry/latest?deviceId=SIM-001` | 获取指定设备的最近记录 |
| POST | `/api/telemetry` | 写入一条遥测记录 |
| GET | `/health` | 检查 HTTP 进程是否存活 |

`[ApiController]` 提供 API 相关的模型绑定与校验行为，例如对无效模型自动返回 HTTP 400。`[Route]` 描述路由，`[HttpGet]`、`[HttpPost]` 指定 HTTP 方法。

常见响应包括 200 OK、201 Created、400 Bad Request、401 Unauthorized、403 Forbidden、404 Not Found 和 500 Internal Server Error。完整的 Controller 代码见第 10 节。

### 7.2 中间件管道

中间件可在请求到达业务端点之前或之后执行代码，也可以提前结束请求。以下模板记录 HTTP 方法、状态码及耗时，作为独立示例插入 `builder.Build()` 得到 `app` 之后、端点映射之前。

```csharp
app.Use(async (context, next) =>
{
    var stopwatch = System.Diagnostics.Stopwatch.StartNew();
    await next(context);
    app.Logger.LogInformation("{Method} {Path} => {Status} in {ElapsedMs} ms",
        context.Request.Method, context.Request.Path,
        context.Response.StatusCode, stopwatch.ElapsedMilliseconds);
});
```

生产系统通常使用框架自带或成熟的 HTTP 日志及异常处理组件。中间件注册顺序影响执行结果。例如异常处理应覆盖后续业务组件，认证通常必须先于授权；如果启用 CORS，应根据路由与认证授权要求安排顺序。`UseAuthentication()` 和 `UseAuthorization()` 还需要相应服务及认证方案的注册，单独添加两行代码并不会自动实现身份认证。

本文的遥测 API 仅用于本地实验，不包含认证，不应直接暴露于互联网或工业生产网。

## 8. Entity Framework Core 与数据库访问

### 8.1 EF Core 的职责

EF Core 是 ORM 框架，负责将实体对象映射到关系数据库，并将可翻译的 LINQ 查询转换为 SQL。PostgreSQL 通常使用 Npgsql 提供程序。

| 类型或方法 | 职责 |
| --- | --- |
| `DbContext` | 表示一组数据库操作的工作单元 |
| `DbSet<TEntity>` | 实体集合及查询入口 |
| `Where` / `Select` / `OrderBy` | 构造查询表达式 |
| `ToListAsync` / `FirstOrDefaultAsync` | 异步执行查询 |
| `Add` / `Remove` | 将实体标记为待插入或删除 |
| `SaveChangesAsync` | 将跟踪的修改提交至数据库 |
| `AsNoTracking` | 不跟踪只读查询的实体 |
| Migration | 管理数据库模式演进 |

例如，以下是完整工程仓储内部会使用的查询模式：

```csharp
var rows = await db.TelemetryRecords
    .AsNoTracking()
    .Where(x => x.DeviceId == deviceId)
    .OrderByDescending(x => x.CollectedAt)
    .ThenByDescending(x => x.Id)
    .Take(100)
    .ToListAsync(cancellationToken);
```

`Where` 和 `OrderBy` 通常只构造查询；直到 `ToListAsync` 等终结操作才执行 SQL。因此，分页和过滤应该放在数据库查询阶段，而不是先把全表载入内存。

### 8.2 事务和迁移

单次 `SaveChangesAsync` 在数据库提供程序支持时通常具有事务性。多个保存操作或 SQL 操作需要共同成功时，可以显式创建事务：

```csharp
await using var transaction = await db.Database.BeginTransactionAsync(ct);
// 在此执行需要原子提交的数据库操作。
await db.SaveChangesAsync(ct);
await transaction.CommitAsync(ct);
```

示例省略了具体业务修改。数据库事务无法直接保证 MQTT 发布和数据库写入之间的原子性；需要跨系统可靠投递时，可以研究 Transactional Outbox 与幂等消费。

EF Migration 记录实体模型的模式变更。开发环境可以通过 `dotnet ef database update` 应用迁移；生产环境应先生成并审核 SQL，做好备份后按团队发布流程执行。不要直接对现有生产库运行本文的初始化命令。

### 8.3 PostgreSQL 与 TimescaleDB

PostgreSQL 可以存储设备信息、配置、任务和遥测数据。TimescaleDB 则是建立在 PostgreSQL 之上的扩展，适合时序查询、数据压缩、保留策略及连续聚合等场景。

本文使用普通 PostgreSQL 表，避免将 TimescaleDB 特有的数据库结构与 .NET 工程基础混在一起。迁移到 hypertable 时应额外设计时间分区字段、包含分区键的唯一约束、索引与数据保留策略；不能认为安装扩展后，EF Core 创建的表会自动成为 hypertable。

## 9. Worker Service 与后台任务

工业应用不仅需要被动响应 HTTP 请求，还需要主动执行设备轮询、MQTT 消息订阅、数据落库、心跳监测等长期任务。这类功能可以使用 `BackgroundService` 实现。

`BackgroundService.ExecuteAsync(CancellationToken stoppingToken)` 描述服务的运行过程。使用 `PeriodicTimer` 或其他可取消的异步等待实现周期任务，而不是在线程中持续空转。对于持续接收消息的 MQTT 客户端，通常应采用订阅回调或异步消息消费模型，而不是机械地套用轮询模板。

生命周期要点：

- 将停止令牌传给网络、等待及数据库操作，支持 Host 优雅退出。
- 每次数据库工作创建独立 DI Scope，避免上下文长期存活。
- 设备通信失败应区分可恢复错误与不可恢复错误，并设置有上限的重试和退避策略。
- 消息处理应考虑队列容量、背压、消息重复与故障恢复。

.NET 10 中 `ExecuteAsync` 整体在后台执行；.NET 8 中首次真正异步等待之前的同步部分可能阻塞其他服务启动。如果有必须在服务开始前完成的初始化，不应依赖 `ExecuteAsync` 的同步前缀，而应采用明确的启动逻辑或生命周期接口。

在小型项目中，也可以直接在 ASP.NET Core 应用中注册 Hosted Service，让 API 和后台任务位于同一进程。本文采用独立 Worker 进程，便于单独部署、排障及理解职责边界。这并不意味着必须引入微服务。

## 10. 完整工程模板：工业设备遥测系统

### 10.1 创建解决方案

以下命令使用 .NET 10 SDK，在 Windows PowerShell 中执行。所有命令从新建的 `IndustrialIoT` 根目录执行（除非另有说明）。

```powershell
mkdir IndustrialIoT
cd IndustrialIoT
dotnet new sln -n IndustrialIoT --format sln

dotnet new classlib -n IndustrialIoT.Domain -o src/IndustrialIoT.Domain -f net10.0
dotnet new classlib -n IndustrialIoT.Application -o src/IndustrialIoT.Application -f net10.0
dotnet new classlib -n IndustrialIoT.Infrastructure -o src/IndustrialIoT.Infrastructure -f net10.0
dotnet new webapi -n IndustrialIoT.Api -o src/IndustrialIoT.Api -f net10.0 --use-controllers --no-openapi
dotnet new worker -n IndustrialIoT.Worker -o src/IndustrialIoT.Worker -f net10.0

# 添加解决方案成员
Get-ChildItem src -Recurse -Filter *.csproj | ForEach-Object { dotnet sln IndustrialIoT.sln add $_.FullName }

# 添加项目依赖
dotnet add src/IndustrialIoT.Application reference src/IndustrialIoT.Domain
dotnet add src/IndustrialIoT.Infrastructure reference src/IndustrialIoT.Domain src/IndustrialIoT.Application
dotnet add src/IndustrialIoT.Api reference src/IndustrialIoT.Application src/IndustrialIoT.Infrastructure
dotnet add src/IndustrialIoT.Worker reference src/IndustrialIoT.Application src/IndustrialIoT.Infrastructure

# 安装数据库提供程序和迁移工具（固定示例版本，不代表最新补丁）
dotnet add src/IndustrialIoT.Infrastructure package Npgsql.EntityFrameworkCore.PostgreSQL --version 10.0.0
dotnet add src/IndustrialIoT.Api package Microsoft.EntityFrameworkCore.Design --version 10.0.0
dotnet new tool-manifest
dotnet tool install dotnet-ef --version 10.0.0
```

示例将 EF Core、Npgsql EF Provider 与迁移工具固定在兼容的 10.0.0 基线，以便说明依赖关系。正式使用时，请更新为团队审核过的兼容安全补丁版本。若目标是 .NET 8，应使用对应的 `net8.0`、EF Core 8.x、兼容的 Npgsql 8.x 和 EF 工具版本，并使用 .NET 8 SDK 的解决方案命令；不建议为新生产部署采用已结束支持的版本。

生成项目后，删除类库模板中的 `Class1.cs`、API 示例 WeatherForecast 及 Worker 模板中的 `Worker.cs`（如存在）。按照下文路径添加代码，并替换两个启动项目的 `Program.cs` 与配置文件。

### 10.2 Domain：定义业务实体

文件：`src/IndustrialIoT.Domain/Entities/Telemetry.cs`

```csharp
namespace IndustrialIoT.Domain.Entities;

public sealed class Telemetry
{
    public long Id { get; set; }
    public string DeviceId { get; set; } = string.Empty;
    public double Temperature { get; set; }
    public DateTimeOffset CollectedAt { get; set; }
}
```

Domain 描述业务对象，不依赖 EF Core、HTTP 或 MQTT 库。本例使用可变实体简化 ORM 映射；更复杂的业务可以通过实体方法封装状态变化和业务约束。

### 10.3 Application：定义业务用例与接口

文件：`src/IndustrialIoT.Application/TelemetryService.cs`

```csharp
using IndustrialIoT.Domain.Entities;

namespace IndustrialIoT.Application;

public sealed record TelemetryDto(
    long Id, string DeviceId, double Temperature, DateTimeOffset CollectedAt);

public interface ITelemetryRepository
{
    Task<Telemetry?> FindAsync(long id, CancellationToken ct);
    Task<IReadOnlyList<Telemetry>> GetLatestAsync(
        string deviceId, int limit, CancellationToken ct);
    Task AddAsync(Telemetry record, CancellationToken ct);
}

public sealed class TelemetryService(ITelemetryRepository repository)
{
    public async Task<TelemetryDto?> FindAsync(long id, CancellationToken ct)
    {
        var entity = await repository.FindAsync(id, ct);
        return entity is null ? null : ToDto(entity);
    }

    public async Task<IReadOnlyList<TelemetryDto>> GetLatestAsync(
        string deviceId, int limit, CancellationToken ct)
    {
        var records = await repository.GetLatestAsync(deviceId, limit, ct);
        return records.Select(ToDto).ToArray();
    }

    public async Task<TelemetryDto> RecordAsync(
        string deviceId, double temperature,
        DateTimeOffset collectedAt, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(deviceId) || deviceId.Length > 64)
            throw new ArgumentException("Invalid device ID", nameof(deviceId));
        if (!double.IsFinite(temperature))
            throw new ArgumentException("Invalid temperature", nameof(temperature));

        var entity = new Telemetry
        {
            DeviceId = deviceId.Trim(),
            Temperature = temperature,
            CollectedAt = collectedAt.ToUniversalTime()
        };
        await repository.AddAsync(entity, ct);
        return ToDto(entity);
    }

    private static TelemetryDto ToDto(Telemetry entity) => new(
        entity.Id, entity.DeviceId, entity.Temperature, entity.CollectedAt);
}
```

Application 声明它需要的数据访问能力，而不决定 PostgreSQL 的具体实现。API 和 Worker 可以复用同一套 `RecordAsync` 业务规则。

### 10.4 Infrastructure：实现 EF Core 数据访问

文件：`src/IndustrialIoT.Infrastructure/Persistence/TelemetryDbContext.cs`

```csharp
using IndustrialIoT.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace IndustrialIoT.Infrastructure.Persistence;

public sealed class TelemetryDbContext(
    DbContextOptions<TelemetryDbContext> options) : DbContext(options)
{
    public DbSet<Telemetry> TelemetryRecords => Set<Telemetry>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        var entity = modelBuilder.Entity<Telemetry>();
        entity.ToTable("telemetry");
        entity.HasKey(x => x.Id);
        entity.Property(x => x.DeviceId).HasMaxLength(64).IsRequired();
        entity.HasIndex(x => new { x.DeviceId, x.CollectedAt });
    }
}
```

文件：`src/IndustrialIoT.Infrastructure/Persistence/EfTelemetryRepository.cs`

```csharp
using IndustrialIoT.Application;
using IndustrialIoT.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace IndustrialIoT.Infrastructure.Persistence;

public sealed class EfTelemetryRepository(TelemetryDbContext db)
    : ITelemetryRepository
{
    public Task<Telemetry?> FindAsync(long id, CancellationToken ct) =>
        db.TelemetryRecords.AsNoTracking()
            .FirstOrDefaultAsync(x => x.Id == id, ct);

    public async Task<IReadOnlyList<Telemetry>> GetLatestAsync(
        string deviceId, int limit, CancellationToken ct) =>
        await db.TelemetryRecords.AsNoTracking()
            .Where(x => x.DeviceId == deviceId)
            .OrderByDescending(x => x.CollectedAt)
            .ThenByDescending(x => x.Id)
            .Take(limit)
            .ToListAsync(ct);

    public async Task AddAsync(Telemetry record, CancellationToken ct)
    {
        db.TelemetryRecords.Add(record);
        await db.SaveChangesAsync(ct);
    }
}
```

文件：`src/IndustrialIoT.Infrastructure/DependencyInjection.cs`

```csharp
using IndustrialIoT.Application;
using IndustrialIoT.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace IndustrialIoT.Infrastructure;

public static class DependencyInjection
{
    public static IServiceCollection AddIndustrialServices(
        this IServiceCollection services, string connectionString)
    {
        services.AddDbContext<TelemetryDbContext>(
            options => options.UseNpgsql(connectionString));
        services.AddScoped<ITelemetryRepository, EfTelemetryRepository>();
        services.AddScoped<TelemetryService>();
        return services;
    }
}
```

`AddIndustrialServices` 是自定义扩展方法，不是框架内置 API。它统一配置两个启动项目所需的业务服务和数据库访问对象。

### 10.5 API：定义 HTTP 接口与启动入口

文件：`src/IndustrialIoT.Api/Controllers/TelemetryController.cs`

```csharp
using System.ComponentModel.DataAnnotations;
using IndustrialIoT.Application;
using Microsoft.AspNetCore.Mvc;

namespace IndustrialIoT.Api.Controllers;

public sealed class CreateTelemetryRequest
{
    [Required, StringLength(64)]
    public string DeviceId { get; set; } = string.Empty;

    [Required]
    public double? Temperature { get; set; }
}

[ApiController]
[Route("api/telemetry")]
public sealed class TelemetryController(TelemetryService service) : ControllerBase
{
    [HttpGet("{id:long}")]
    public async Task<ActionResult<TelemetryDto>> GetById(
        long id, CancellationToken ct)
    {
        var record = await service.FindAsync(id, ct);
        if (record is null) return NotFound();
        return Ok(record);
    }

    [HttpGet("latest")]
    public async Task<ActionResult<IReadOnlyList<TelemetryDto>>> GetLatest(
        [FromQuery, Required, StringLength(64)] string deviceId,
        CancellationToken ct,
        [FromQuery, Range(1, 1000)] int limit = 100)
    {
        if (string.IsNullOrWhiteSpace(deviceId)) return BadRequest();
        return Ok(await service.GetLatestAsync(deviceId.Trim(), limit, ct));
    }

    [HttpPost]
    public async Task<ActionResult<TelemetryDto>> Create(
        [FromBody] CreateTelemetryRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.DeviceId)
            || request.Temperature is not double temperature
            || !double.IsFinite(temperature))
            return BadRequest("Invalid telemetry data");

        var record = await service.RecordAsync(
            request.DeviceId, temperature, DateTimeOffset.UtcNow, ct);
        return CreatedAtAction(nameof(GetById), new { id = record.Id }, record);
    }
}
```

文件：`src/IndustrialIoT.Api/Program.cs`

```csharp
using IndustrialIoT.Infrastructure;

var builder = WebApplication.CreateBuilder(args);

var connectionString = builder.Configuration.GetConnectionString("IndustrialDb");
if (string.IsNullOrWhiteSpace(connectionString))
    throw new InvalidOperationException("Missing ConnectionStrings:IndustrialDb");

builder.Services.AddIndustrialServices(connectionString);
builder.Services.AddControllers();
builder.Services.AddProblemDetails();

var app = builder.Build();
app.UseExceptionHandler();
app.MapGet("/health", () => Results.Ok(new { status = "ok" }));
app.MapControllers();
app.Run();
```

`/health` 仅证明 API 进程能够响应请求，并不代表数据库或 MQTT Broker 已就绪。实际部署可增加基于 ASP.NET Core Health Checks 的独立 readiness 检查。

### 10.6 Worker：周期性模拟设备采集

文件：`src/IndustrialIoT.Worker/TelemetryWorker.cs`

```csharp
using IndustrialIoT.Application;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;

namespace IndustrialIoT.Worker;

public sealed class TelemetryOptions
{
    public string DeviceId { get; set; } = "SIM-001";
    public int IntervalSeconds { get; set; } = 5;
}

public sealed class TelemetryWorker(
    IServiceScopeFactory scopeFactory,
    IOptions<TelemetryOptions> options,
    ILogger<TelemetryWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var settings = options.Value;
        using var timer = new PeriodicTimer(
            TimeSpan.FromSeconds(settings.IntervalSeconds));

        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken))
            {
                await using var scope = scopeFactory.CreateAsyncScope();
                var service = scope.ServiceProvider
                    .GetRequiredService<TelemetryService>();

                // 模拟采集结果；不连接真实设备或 MQTT Broker。
                var temperature = Math.Round(20 + Random.Shared.NextDouble() * 30, 2);
                var result = await service.RecordAsync(settings.DeviceId,
                    temperature, DateTimeOffset.UtcNow, stoppingToken);

                logger.LogInformation("Saved telemetry {Id} for {DeviceId}: {Temperature}",
                    result.Id, result.DeviceId, result.Temperature);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            logger.LogInformation("Telemetry worker stopped");
        }
    }
}
```

文件：`src/IndustrialIoT.Worker/Program.cs`

```csharp
using IndustrialIoT.Infrastructure;
using IndustrialIoT.Worker;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

var builder = Host.CreateApplicationBuilder(args);

var connectionString = builder.Configuration.GetConnectionString("IndustrialDb");
if (string.IsNullOrWhiteSpace(connectionString))
    throw new InvalidOperationException("Missing ConnectionStrings:IndustrialDb");

builder.Services.AddIndustrialServices(connectionString);
builder.Services.AddOptions<TelemetryOptions>()
    .Bind(builder.Configuration.GetSection("Telemetry"))
    .Validate(o => !string.IsNullOrWhiteSpace(o.DeviceId)
        && o.DeviceId.Length <= 64
        && o.IntervalSeconds >= 1, "Invalid telemetry options")
    .ValidateOnStart();
builder.Services.AddHostedService<TelemetryWorker>();

using var host = builder.Build();
await host.RunAsync();
```

这里用随机温度模拟遥测数据，并选择在非取消异常时让 Host 按默认行为停止，而不是无条件吞掉错误继续运行。生产系统需要按故障类型设计重试、断线重连及持久化缓冲策略，并由进程管理器监控服务状态。

### 10.7 配置与数据库初始化

将第 6.1 节的 JSON 分别写入 API 与 Worker 的 `appsettings.json`。两个进程连接同一个实验数据库，不使用公司的业务数据库。

如果已有可用的 PostgreSQL / TimescaleDB 实例，建议创建一个独立数据库 `dotnet_lab`，使用有权限的账号连接即可。如果没有，可以临时通过 Docker 启动 PostgreSQL（端口使用 55432，避免与现有 5432 服务冲突）：

```powershell
# 仅供本机学习。替换为你自己的实验密码，并与下方连接字符串保持一致。
docker run --name dotnet-lab-db -e POSTGRES_PASSWORD=YOUR_LOCAL_PASSWORD -e POSTGRES_DB=dotnet_lab -p 127.0.0.1:55432:5432 -v dotnet-lab-data:/var/lib/postgresql/data -d postgres:16

docker exec dotnet-lab-db pg_isready -U postgres -d dotnet_lab

$env:ConnectionStrings__IndustrialDb = 'Host=localhost;Port=55432;Database=dotnet_lab;Username=postgres;Password=YOUR_LOCAL_PASSWORD'
```

如果复用现有容器，请修改连接端口、数据库名和账号。注意不能在 Docker 已初始化的数据目录中仅靠重新设置 `POSTGRES_PASSWORD` 改变已有账号密码。

在解决方案根目录执行：

```powershell
dotnet restore
dotnet build IndustrialIoT.sln
dotnet tool restore

dotnet ef migrations add InitialCreate --project src/IndustrialIoT.Infrastructure --startup-project src/IndustrialIoT.Api --output-dir Migrations
dotnet ef database update --project src/IndustrialIoT.Infrastructure --startup-project src/IndustrialIoT.Api
```

`--project` 指定保存迁移文件的类库，`--startup-project` 指定提供 Host、DI 及连接字符串的可执行项目。`InitialCreate` 只需创建一次，后续使用新的迁移名称描述变更；已有迁移时无需重复生成。

### 10.8 启动和验证

分别打开两个 PowerShell 终端，进入解决方案根目录，在两个终端分别设置 10.7 节的数据库连接环境变量。

终端 A：启动 API，固定本地 HTTP 端口，并忽略模板的启动配置：

```powershell
dotnet run --project src/IndustrialIoT.Api --no-launch-profile -- --urls http://localhost:5080
```

终端 B：启动模拟采集服务：

```powershell
dotnet run --project src/IndustrialIoT.Worker --no-launch-profile
```

终端 C：测试 API：

```powershell
Invoke-RestMethod 'http://localhost:5080/health'
Invoke-RestMethod 'http://localhost:5080/api/telemetry/latest?deviceId=SIM-001&limit=5'

$body = @{ deviceId = 'MANUAL-001'; temperature = 32.5 } | ConvertTo-Json
$record = Invoke-RestMethod -Method Post -Uri 'http://localhost:5080/api/telemetry' -ContentType 'application/json' -Body $body
$record
Invoke-RestMethod "http://localhost:5080/api/telemetry/$($record.id)"
```

预期结果：Worker 每隔约 5 秒写入一条 `SIM-001` 数据，API 可以查询最近的记录；手动 POST 返回 HTTP 201，返回的数据包含数据库生成的 ID。实际 ID、时间和随机温度会随运行变化。例如：

```json
{
  "id": 12,
  "deviceId": "MANUAL-001",
  "temperature": 32.5,
  "collectedAt": "2026-12-11T12:00:00+00:00"
}
```

如果使用上面的 Docker 数据库，还可以直接核对表内容：

```powershell
docker exec -it dotnet-lab-db psql -U postgres -d dotnet_lab -c 'SELECT * FROM telemetry ORDER BY "Id" DESC LIMIT 5;'
```

在 Windows PowerShell 的部分版本中，原生命令的双引号转义可能有差异；如果出现 SQL 引号错误，可先用 `docker exec -it dotnet-lab-db psql -U postgres -d dotnet_lab` 进入交互环境，再执行 SQL：

```sql
SELECT * FROM telemetry ORDER BY "Id" DESC LIMIT 5;
```

使用 Ctrl+C 停止 API 和 Worker；退出 psql 使用 `\q`。如果希望停止实验数据库而保留数据，执行 `docker stop dotnet-lab-db`；下次使用 `docker start dotnet-lab-db`。

### 10.9 工程中的 MQTT 扩展点

当前模板实现了模拟采集、业务处理、数据库写入和 HTTP 查询四个环节。真实工业项目中，Worker 可以替换为 MQTT 订阅服务。以下代码为目标接口示意，并非已接入 MQTTnet 的实现：

```csharp
public sealed record DeviceMessage(
    string MessageId, string DeviceId, double Temperature,
    DateTimeOffset CollectedAt);

public interface IDeviceMessageSource
{
    IAsyncEnumerable<DeviceMessage> ReadAsync(CancellationToken ct);
}
```

MQTT 客户端负责连接 Broker、订阅 Topic、解析消息；Worker 从消息源获取数据，并创建 DI Scope 调用业务服务。真实采集应保留设备侧采集时间，不要统一覆盖成服务器接收时间；还应依据消息 ID 或业务唯一键进行幂等写入。数据库写入成功前后的 MQTT 确认策略需要依据客户端库和 QoS 实际语义设计。

此前的 [MQTT 专题](/posts/dotnet-mqtt/)已介绍通信协议及客户端使用，因此本文不再重复引入 MQTTnet 版本相关的 API 代码，也不伪称本示例已连接真实设备。

![工业设备数据经 MQTT Broker、Worker 和数据库传递，并由 Web API 提供查询的链路]()

## 11. 工程分层与项目组织

### 11.1 依赖方向

上述模板采用简化的分层架构，项目引用方向如下：

```mermaid
graph TD
  API[API] --> APP[Application]
  API --> INF[Infrastructure]
  WORKER[Worker] --> APP
  WORKER --> INF
  INF --> APP
  INF --> DOMAIN[Domain]
  APP --> DOMAIN
```

Domain 不依赖 HTTP 或数据库实现；Application 定义用例及数据访问接口；Infrastructure 实现这些接口；API 和 Worker 作为两个组合根，通过 DI 将抽象与具体实现装配起来。

需要区分编译期依赖与运行时调用：Application 在运行时可以调用由 Infrastructure 实现的 Repository，而编译期并不需要引用 Infrastructure 项目。这就是依赖倒置在分层工程中的具体体现。

对于简单的 CRUD 项目，直接在同一个 Web API 工程中划分 `Controllers`、`Services`、`Data` 目录也完全合理；EF Core 自身已经具备仓储及工作单元的部分能力，并非每个 DbSet 都需要再包一层通用 Repository。分层的价值来自职责清晰，而不是项目数量。

### 11.2 阅读已有 .NET 项目的方法

| 首先查看的内容 | 能解决的问题 |
| --- | --- |
| `.sln` / `.slnx` | 工程由哪些模块组成 |
| `.csproj` / `Directory.Packages.props` | 目标框架、依赖包和项目引用 |
| `Program.cs` / `Startup.cs` | 启动入口、服务注册、中间件 |
| `appsettings*.json` | 数据库、MQTT 等连接配置 |
| Controller / Endpoint | HTTP 接口及调用入口 |
| Service / Handler | 实际业务逻辑 |
| Entity / Repository / DbContext | 数据模型和持久化实现 |
| Worker / HostedService | 持续运行的任务 |
| Migrations / SQL 脚本 | 数据库表结构与历史变更 |

部分企业框架会通过模块扫描、扩展方法或自动注册隐藏 DI 细节，也可能使用 SqlSugar、Dapper 或直接 Npgsql，而不是 EF Core。阅读公司代码时，应以其实际项目引用和启动配置为准，不要强行套用本文的模板。

### 11.3 工业应用中的两条数据链路

| 数据链路 | 主要职责 |
| --- | --- |
| 设备采集链路 | PLC / 传感器、边缘程序、MQTT Broker、Worker、数据库 |
| 业务访问链路 | Web 前端、ASP.NET Core API、业务服务、数据库 |

这两条链路不需要为每个请求同步等待设备响应。Worker 持续处理设备数据，API 读取已持久化的状态。对于控制类指令，还需要独立考虑鉴权、命令确认、超时、审计及 PLC 安全联锁。遥测监控服务不应直接承担设备的安全关键实时控制职责。

## 12. 项目构建、发布与部署

### 12.1 构建与发布

```powershell
dotnet restore
dotnet build IndustrialIoT.sln -c Release

dotnet publish src/IndustrialIoT.Api -c Release -o publish/api --self-contained false
dotnet publish src/IndustrialIoT.Worker -c Release -o publish/worker --self-contained false
```

上述命令采用依赖框架发布，目标环境需安装对应 Runtime，API 还需要 ASP.NET Core Runtime。若有自动化测试项目，应在发布之前执行 `dotnet test`；本文没有提供测试项目，因此不要将构建成功等同于测试通过。

发布结果通常包含程序集、依赖清单、运行时配置、应用配置等文件。不要只复制某一个 DLL。

在配置好连接字符串的终端中，分别执行以下命令（API 与 Worker 应在不同进程中运行）：

```powershell
dotnet publish/api/IndustrialIoT.Api.dll --urls http://localhost:5080
# 在另一个终端中执行：
dotnet publish/worker/IndustrialIoT.Worker.dll
```

如果希望目标服务器不预先安装 .NET，可以使用自包含发布：

```powershell
dotnet publish src/IndustrialIoT.Api -c Release -r linux-x64 --self-contained true -o publish/api-linux
```

`linux-x64` 是目标平台 RID；Windows x64 对应 `win-x64`。自包含发布仍需要满足目标系统的原生依赖要求，并且运行时安全补丁需要通过重新发布交付。

### 12.2 Docker 部署模板

以下 Dockerfile 可放在解决方案根目录，用于构建 API 镜像（使用 Linux .NET 10 官方镜像）：

```dockerfile
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS build
WORKDIR /src
COPY . .
RUN dotnet publish src/IndustrialIoT.Api/IndustrialIoT.Api.csproj -c Release -o /app/publish --self-contained false

FROM mcr.microsoft.com/dotnet/aspnet:10.0 AS runtime
WORKDIR /app
COPY --from=build /app/publish .
ENV ASPNETCORE_HTTP_PORTS=8080
EXPOSE 8080
USER $APP_UID
ENTRYPOINT ["dotnet", "IndustrialIoT.Api.dll"]
```

建议在 `.dockerignore` 排除 `.git`、`**/bin`、`**/obj`、`publish` 及任何本地凭据文件。Worker 的 Dockerfile 类似，但最终基础镜像可以使用 `mcr.microsoft.com/dotnet/runtime:10.0`，发布项目改为 Worker，移除 HTTP 端口设置。

```powershell
docker build -t industrial-iot-api:lab .
```

容器间数据库连接应使用共享 Docker 网络上的数据库服务名，例如 `Host=dotnet-lab-db;Port=5432`，而不是 API 容器自己的 `localhost`。若要将实验数据库和 API 接到同一个网络，可在已启动实验数据库的情况下执行：

```powershell
docker network create dotnet-lab-net
docker network connect dotnet-lab-net dotnet-lab-db
$env:ConnectionStrings__IndustrialDb = 'Host=dotnet-lab-db;Port=5432;Database=dotnet_lab;Username=postgres;Password=YOUR_LOCAL_PASSWORD'
docker run --rm --name industrial-iot-api --network dotnet-lab-net -p 127.0.0.1:5080:8080 -e ConnectionStrings__IndustrialDb industrial-iot-api:lab
```

运行前须确保已执行数据库迁移，并停止占用本机 5080 端口的 API。上述连接字符串是容器网络版本，之后若重新在宿主机启动应用，需改回 10.7 节的连接配置。正式部署时还需要认证授权、TLS、受控凭据、健康检查、日志、监控和备份。环境变量会暴露给有容器管理权限的人员，并不是完整的生产凭据保管方案。

### 12.3 常见故障定位

| 现象 | 排查方向 |
| --- | --- |
| SDK not found / NETSDK1045 | `dotnet --list-sdks`、`global.json`、目标框架 |
| NU1101 / NU1301 | NuGet 源、内网网络、包版本、访问权限 |
| NU190x | 软件包安全审计，查看公告并升级兼容版本 |
| Unable to resolve service | DI 是否注册对应类型及其依赖 |
| Cannot consume scoped service from singleton | Hosted Service 是否错误注入 Scoped 对象 |
| Address already in use | HTTP 端口被占用，检查启动配置 |
| PostgreSQL 28P01 | 数据库角色及密码是否正确 |
| PostgreSQL 3D000 | 连接的数据库是否存在 |
| PostgreSQL 42P01 | 表是否存在、迁移是否已执行、schema 是否正确 |
| Worker 不再写入 | 查看异常日志、Host 状态、数据库连接及任务取消情况 |

## 结语

对已有编程经验的工程师而言，学习 .NET 的核心不是记住所有框架 API，而是理解应用如何被启动、对象如何被装配、请求如何被处理、数据如何被持久化，以及后台任务如何与整个应用生命周期协同。

在工业物联网项目中，ASP.NET Core 通常承担业务访问入口，Worker 或其他长期运行组件承担数据采集和异步处理，数据库负责持久化，MQTT 等工业通信技术则负责不同节点之间的数据流转。理解这些职责边界后，即可将学习重心转向工业通信、设备业务与时序数据处理，而不必在 .NET 框架本身长期停留。

本文代码是用于学习的工程模板，采用常规 PostgreSQL 和模拟遥测；没有在撰写环境中实际执行 .NET 编译、数据库迁移或容器运行。上线前应使用目标 SDK 和真实依赖版本完成构建、测试及安全审查。

## 参考资料

- [Microsoft Learn：.NET 概述](https://learn.microsoft.com/dotnet/core/introduction)
- [Microsoft Learn：ASP.NET Core Fundamentals（.NET 10）](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/?view=aspnetcore-10.0)
- [Microsoft Learn：Generic Host](https://learn.microsoft.com/en-us/aspnet/core/fundamentals/host/generic-host?view=aspnetcore-10.0)
- [Microsoft Learn：Dependency Injection](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection)
- [Microsoft Learn：.NET 10 的 SLNX 默认格式](https://learn.microsoft.com/en-us/dotnet/core/compatibility/sdk/10.0/dotnet-new-sln-slnx-default)
- [Microsoft Learn：.NET 10 BackgroundService 行为变更](https://learn.microsoft.com/en-us/dotnet/core/compatibility/extensions/10.0/backgroundservice-executeasync-task)
- [Microsoft Learn：EF Core CLI](https://learn.microsoft.com/en-us/ef/core/cli/dotnet)
- [Microsoft Learn：EF Core 迁移部署](https://learn.microsoft.com/en-us/ef/core/managing-schemas/migrations/applying)
- [Npgsql EF Core Provider 10.0.0](https://www.nuget.org/packages/Npgsql.EntityFrameworkCore.PostgreSQL/10.0.0)
- [Microsoft Learn：.NET 应用发布](https://learn.microsoft.com/en-us/dotnet/core/deploying/)
- [.NET 支持策略](https://dotnet.microsoft.com/en-us/platform/support/policy/dotnet-core)
