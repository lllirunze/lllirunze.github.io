---
title: PLC 工作原理与 TCP 报文通信：从现场信号到 .NET 遥测数据
published: 2026-12-14
description: '面向 .NET 开发者，理解 PLC 如何处理现场信号，以及如何用 TCP 组帧、解析二进制报文并接收设备遥测。'
image: '../../assets/images/posts/csharp/plc.webp'
tags: ['plc', 'tcp', 'dotnet', 'iot']
category: 'Development'
draft: false
lang: 'zh-CN'
---

在堆取料机、装船机等工业设备中，电机运行状态、位置、速度、温度、限位信号等数据首先产生于现场。后端软件通常不会直接连接每一个传感器，而是通过 PLC 或边缘程序获取设备的运行信息，再进行监控、报警、历史存储和业务分析。

理解这一过程，实际上需要回答两个问题：PLC 如何获得并处理现场数据？这些数据如何通过 TCP 变成服务端能够理解的业务对象？

## 1. PLC：工业设备的现场控制器

PLC（Programmable Logic Controller，可编程逻辑控制器）是一种专门面向工业控制的计算设备。它通过输入模块获取现场信息，运行预先编写的控制逻辑，并通过输出模块与执行设备交互。

| 组成 | 作用 | 常见实例 |
| --- | --- | --- |
| CPU | 执行控制程序、管理内部数据 | PLC 主控模块 |
| DI（数字量输入） | 接收离散状态 | 限位开关、按钮、运行反馈 |
| DO（数字量输出） | 输出离散信号 | 指示灯、继电器控制信号 |
| AI（模拟量输入） | 获取连续测量值 | 温度、压力、液位、电流 |
| AO（模拟量输出） | 输出连续控制信号 | 模拟设定值 |
| 存储器 | 保存程序、变量、状态及数据 | 内部变量、数据块 |
| 通信接口 | 与其他控制器或上位系统交换数据 | 工业以太网接口 |

PLC 并不是负责存储历史数据或提供 Web API 的普通服务器。它的主要目标是按照确定的控制逻辑和时序要求完成现场控制，并适应工业环境。

### 1.1 扫描周期（Scan Cycle）

经典 PLC 循环任务可以抽象为：采集输入、执行程序、更新输出，并处理通信与内部诊断等工作，随后继续下一轮循环。

```mermaid
flowchart LR
    A[读取输入] --> B[执行控制逻辑]
    B --> C[更新输出]
    C --> D[通信与诊断]
    D --> A
```

这是一种概念模型，并不代表所有 PLC 的实际任务顺序完全相同。不同设备可能存在异步 I/O 更新、周期任务、中断任务及独立的通信调度。扫描周期也不一定等于数据上报周期。

例如，PLC 可以每 10 ms 执行一次控制任务，而每 1000 ms 向服务器上报一次状态。这两个数值仅为说明用途，具体周期由设备能力与项目要求决定。

### 1.2 PLC 程序与数据区

常见的 PLC 编程表示方式包括 LD（梯形图）、ST（结构化文本）和 FBD（功能块图）。对后端工程师而言，现阶段能够识别变量、数据类型和数据区即可，无须掌握具体的控制程序编写。

| 常见类型名称 | 典型含义 | C# 对应类型 |
| --- | --- | --- |
| BOOL | 布尔状态 | bool |
| BYTE | 8 位数据 | byte |
| WORD | 16 位位串 | ushort（作为位串容器） |
| INT | 16 位有符号整数 | short |
| UINT | 16 位无符号整数 | ushort |
| DINT | 32 位有符号整数 | int |
| UDINT | 32 位无符号整数 | uint |
| REAL | 32 位浮点数 | float |
| LREAL | 64 位浮点数 | double |

上述为常见 IEC 风格类型及对应关系；实际 PLC 的命名、内存布局、字符串格式、BOOL 打包方式及字节序均需要以厂商和项目文档为准。变量在 PLC 内存中的位置不一定等于它在通信报文中的偏移位置。

### 1.3 PLC、HMI、边缘程序与服务端的区别

| 组件 | 主要职责 |
| --- | --- |
| PLC | 现场控制、信号采集、设备状态维护 |
| HMI（人机界面） | 现场操作与状态展示 |
| 边缘程序 | 数据采集、协议适配、缓存和转发 |
| 服务端 | 业务处理、设备监控、数据存储、接口服务 |
| TimescaleDB | 历史遥测数据存储及时间窗口统计 |

设备的实时控制与安全联锁应留在经过验证的现场控制及安全系统中，而非依赖普通 TCP 服务或数据库。本文所有示例均为只读遥测，不向真实机械发送动作命令。

## 2. PLC 与服务端之间的 TCP 通信

TCP（Transmission Control Protocol，传输控制协议）是建立在 IP 之上的面向连接的传输层协议。它为两个应用程序提供可靠、有序的双向字节流，包括丢失数据的重传和流量控制。

但 TCP 本身不知道收到的字节是温度、速度还是设备编号。**TCP 解决的是字节如何传输，应用层报文规范解决的是字节代表什么。**

### 2.1 两种常见连接方式

| 模式 | PLC 或边缘程序 | .NET 服务端 |
| --- | --- | --- |
| 主动上报 | TCP Client，主动建立连接并发送数据 | TCP Server，监听端口并接收 |
| 主动采集 | TCP Server，提供已实现的通信接口 | TCP Client，连接并按约定请求或读取 |

TCP Client/Server 仅表示谁发起连接、谁监听连接，不限制建立连接以后数据的发送方向。能否使用原始 TCP 通信、支持哪种角色以及是否需要额外网关，取决于 PLC 型号和现场配置。不能假设任意 PLC 的以太网端口都会接受自定义报文。

本文采用主动上报模式：模拟 PLC 连接服务端，并定期发送设备状态。

```mermaid
sequenceDiagram
    participant P as PLC / 边缘程序
    participant S as .NET TCP 服务
    P->>S: SYN
    S-->>P: SYN + ACK
    P->>S: ACK
    Note over P,S: TCP 连接建立
    P->>S: 遥测报文 42
    P->>S: 遥测报文 43
    Note over S: 组帧、解析、校验、处理
```

TCP 的 ACK 只确认传输层接收情况，并不表示后端应用已经解析报文、写入数据库或完成业务操作。若项目要求业务处理确认，应在应用层另行定义确认机制。

### 2.2 TCP 不保留应用层报文边界

假设设备连续发送两条各 18 字节的业务报文，服务端一次 `ReadAsync` 可能得到 5 字节、13 字节、36 字节，或者其他长度。应用程序每次写入的数据范围与接收程序每次读取的数据范围没有一一对应关系。

| 读取现象 | 含义 |
| --- | --- |
| 一次读到完整报文 | 恰好满足业务帧长度 |
| 半包 / 拆包 | 一条业务帧分多次读取 |
| 粘包 | 一次读取包含多条业务帧或部分后续帧 |
| 返回 0（请求非零字节时） | 对端有序关闭发送方向，字节流结束 |

拆包、粘包并不是 TCP 出错，而是正常的字节流行为。不能使用 `Thread.Sleep`、固定大小的接收缓冲区、`DataAvailable` 或单次 `ReadAsync` 来判断是否已经收到完整业务帧。

常见的应用层组帧方法：固定长度、分隔符、固定报文头加长度字段。本文选用第三种方法，便于理解实际工业项目中的报文解析。

## 3. 二进制报文格式与字段映射

下面定义一个**纯教学用途的自定义应用层报文**。它不是任何 PLC 厂商的协议，也不是公司的实际接口规范。

报文分为 6 字节头部和 12 字节载荷，全部多字节整数采用大端序（Big Endian）。长度字段表示载荷长度，不包含头部。

| 字节偏移（从 0 开始） | 长度 | 字段 | 数据类型 / 说明 |
| ---: | ---: | --- | --- |
| 0 | 2 | Magic | 固定标识 `AA 55` |
| 2 | 1 | Version | 协议版本 `01` |
| 3 | 1 | MessageType | 遥测类型 `01` |
| 4 | 2 | PayloadLength | UInt16，载荷字节数，本例为 12 |
| 6 | 2 | DeviceId | UInt16，设备编号 |
| 8 | 4 | Sequence | UInt32，消息序号 |
| 12 | 2 | Status | UInt16，状态位集合 |
| 14 | 2 | TemperatureRaw | Int16，温度乘以 10 |
| 16 | 2 | SpeedRaw | UInt16，速度（m/s）乘以 1000 |

图示（字段分组）：

```text
| AA 55 | 01 | 01 | 00 0C | 00 01 | 00 00 00 2A | 00 01 | 01 6D | 04 E2 |
| Magic |Ver |Type| Length| DevId |   Sequence   | Status| Temp  | Speed |
|---------- Header --------|---------------- Payload --------------------|
```

其中 Header 是前 6 字节（直到 `00 0C`），Payload 是其余 12 字节；上方文本用于说明字段分组，不代表固定宽度的存储结构。

将整个报文写为一串十六进制：

```text
AA 55 01 01 00 0C 00 01 00 00 00 2A 00 01 01 6D 04 E2
```

解码结果：

| 字段 | 解析过程 | 结果 |
| --- | --- | --- |
| PayloadLength | `0x000C` | 12 bytes |
| DeviceId | `0x0001` | 1 |
| Sequence | `0x0000002A` | 42 |
| Status | `0x0001` | bit 0 为 1 |
| Temperature | `0x016D = 365`，除以 10 | 36.5 ℃ |
| Speed | `0x04E2 = 1250`，除以 1000 | 1.25 m/s |

十六进制只是展示二进制数据的一种方式。`AA 55` 代表两个字节，而发送 UTF-8 字符串 `"AA55"` 会得到四个 ASCII 字节，两者不能混用。

### 3.1 大端序与小端序

以整数 `0x1234` 为例：

| 编码方式 | 字节排列 |
| --- | --- |
| Big Endian（大端序） | `12 34` |
| Little Endian（小端序） | `34 12` |

TCP/IP 自身使用网络字节序的字段，不代表应用层载荷也一定采用大端序。读取 PLC 报文时应检查字段规范中规定的字节序，某些 32 位值还可能存在独立的 16 位字顺序（word order）。

C# 推荐通过 `BinaryPrimitives` 显式读取数值，而不是依赖主机平台的默认字节序。

```csharp
using System.Buffers.Binary;

byte[] bytes = { 0x01, 0x6D };
short raw = BinaryPrimitives.ReadInt16BigEndian(bytes);
double temperature = raw / 10.0; // 36.5

byte[] negative = { 0xFF, 0x9C };
short negativeRaw = BinaryPrimitives.ReadInt16BigEndian(negative);
Console.WriteLine(negativeRaw / 10.0); // -10
```

如果文档规定为 IEEE 754 单精度浮点数（REAL），可使用 `BinaryPrimitives.ReadSingleBigEndian` 或相应的小端序方法，不应直接将浮点数的二进制位当作整数数值。

### 3.2 状态位与位运算

工业报文常将多个开关量状态放入一个 WORD 中。本例约定 bit 0 表示运行状态，bit 1 表示故障状态，其余位保留。

```csharp
ushort status = 0x0003;
bool running = (status & (1 << 0)) != 0;
bool fault = (status & (1 << 1)) != 0;
```

`0x0003` 的最低两位均为 1，因此两个状态都为 true。位号、有效电平、保留位及组合状态的含义必须由接口规范决定，不能仅凭变量名称猜测。

### 3.3 为什么工业报文常使用缩放整数？

使用 `365` 代表 `36.5 ℃` 可以固定字段长度，并避免双方对浮点格式的理解不一致。但是这种设计有固定精度和数值范围，必须明确单位、缩放比例、符号、无效值约定与溢出处理方式。

## 4. C#/.NET TCP 接收端与模拟 PLC

以下模板使用 .NET 自带的 `TcpListener`、`TcpClient`、`NetworkStream` 和 `BinaryPrimitives`，不需要安装额外 NuGet 包。

在 Windows PowerShell 中创建实验项目：

```powershell
dotnet new console -n PlcTcpDemo -f net8.0
cd PlcTcpDemo
```

如果只安装了 .NET 10 SDK 且模板支持对应目标框架，可将 `net8.0` 改为 `net10.0`。也可以用 `dotnet --list-sdks` 和 `dotnet --list-runtimes` 确认环境。

将项目的 `Program.cs` 完整替换为以下代码。同一个程序提供 `server`、`client` 和 `test` 三种模式。

```csharp
using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;

using var stop = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    stop.Cancel();
};

try
{
    switch (args.FirstOrDefault())
    {
        case "server":
            await RunServerAsync(stop.Token);
            break;
        case "client":
            await RunSimulatorAsync(stop.Token);
            break;
        case "test":
            await RunTestsAsync();
            break;
        default:
            Console.WriteLine("Usage: dotnet run -- server|client|test");
            break;
    }
}
catch (OperationCanceledException) when (stop.IsCancellationRequested)
{
    Console.WriteLine("Stopped.");
}

static async Task RunServerAsync(CancellationToken ct)
{
    // 本地实验：仅监听回环地址，不暴露到工控网络。
    var listener = new TcpListener(IPAddress.Loopback, 9000);
    listener.Start();
    Console.WriteLine("Listening on 127.0.0.1:9000");

    try
    {
        // 教学简化：逐个处理客户端，一次只处理一个连接。
        while (!ct.IsCancellationRequested)
        {
            using TcpClient client = await listener.AcceptTcpClientAsync(ct);
            Console.WriteLine($"Connected: {client.Client.RemoteEndPoint}");
            using NetworkStream stream = client.GetStream();

            try
            {
                while (!ct.IsCancellationRequested)
                {
                    // 从等待帧的第一个字节开始计算整帧超时。
                    using var deadline = CancellationTokenSource
                        .CreateLinkedTokenSource(ct);
                    deadline.CancelAfter(TimeSpan.FromSeconds(10));

                    Telemetry? data = await PlcFrame.ReadAsync(
                        stream, deadline.Token);

                    if (data is null)
                        break; // 正常 EOF

                    Console.WriteLine(
                        $"Device={data.DeviceId}, Seq={data.Sequence}, " +
                        $"Running={data.Running}, Fault={data.Fault}, " +
                        $"Temp={data.TemperatureC:F1} C, " +
                        $"Speed={data.SpeedMps:F3} m/s");
                }
            }
            catch (OperationCanceledException) when (!ct.IsCancellationRequested)
            {
                Console.WriteLine("Frame/idle timeout; closing connection.");
            }
            catch (InvalidDataException ex)
            {
                Console.WriteLine($"Invalid frame: {ex.Message}");
            }
            catch (IOException ex)
            {
                Console.WriteLine($"Incomplete frame or I/O error: {ex.Message}");
            }
            catch (SocketException ex)
            {
                Console.WriteLine($"Socket error: {ex.Message}");
            }
            finally
            {
                Console.WriteLine("Disconnected.");
            }
        }
    }
    finally
    {
        listener.Stop();
    }
}

static async Task RunSimulatorAsync(CancellationToken ct)
{
    using var client = new TcpClient();
    await client.ConnectAsync(IPAddress.Loopback, 9000, ct);
    using NetworkStream stream = client.GetStream();

    byte[] a = PlcFrame.Encode(1, 42, 1, 365, 1250);
    byte[] b = PlcFrame.Encode(1, 43, 1, 370, 1300);
    byte[] c = PlcFrame.Encode(1, 44, 0, 368, 0);

    // 一帧拆成两次写入，模拟半包场景。
    await stream.WriteAsync(a.AsMemory(0, 5), ct);
    await Task.Delay(100, ct);
    await stream.WriteAsync(a.AsMemory(5), ct);

    // 两帧合并为一次写入，模拟连续报文场景。
    byte[] combined = b.Concat(c).ToArray();
    await stream.WriteAsync(combined.AsMemory(), ct);

    Console.WriteLine("Sent 3 telemetry frames.");
}

static async Task RunTestsAsync()
{
    byte[] a = PlcFrame.Encode(1, 42, 1, 365, 1250);
    byte[] b = PlcFrame.Encode(1, 43, 3, -100, 0);
    string expected = "AA550101000C00010000002A0001016D04E2";
    Check(Convert.ToHexString(a) == expected, "known hex vector");

    // 用限制每次读取最多 3 字节的流确定性地模拟短读。
    using var stream = new ShortReadStream(a.Concat(b).ToArray());
    Telemetry? first = await PlcFrame.ReadAsync(stream, CancellationToken.None);
    Telemetry? second = await PlcFrame.ReadAsync(stream, CancellationToken.None);
    Check(first is { Sequence: 42, Running: true, Fault: false }
        && first.TemperatureC == 36.5 && first.SpeedMps == 1.25,
        "first frame");
    Check(second is { Sequence: 43, Fault: true }
        && second.TemperatureC == -10, "second frame / signed value");
    Check(await PlcFrame.ReadAsync(stream, CancellationToken.None) is null,
        "clean EOF");

    using var truncated = new MemoryStream(a[..^1]);
    try
    {
        await PlcFrame.ReadAsync(truncated, CancellationToken.None);
        throw new Exception("Truncated frame should fail.");
    }
    catch (EndOfStreamException)
    {
        Console.WriteLine("PASS: truncated frame");
    }

    byte[] invalid = (byte[])a.Clone();
    invalid[5] = 0xFF; // 非法载荷长度
    using var bad = new MemoryStream(invalid);
    try
    {
        await PlcFrame.ReadAsync(bad, CancellationToken.None);
        throw new Exception("Invalid length should fail.");
    }
    catch (InvalidDataException)
    {
        Console.WriteLine("PASS: invalid length");
    }
}

static void Check(bool condition, string name)
{
    if (!condition) throw new Exception($"FAIL: {name}");
    Console.WriteLine($"PASS: {name}");
}

record Telemetry(
    ushort DeviceId,
    uint Sequence,
    ushort Status,
    double TemperatureC,
    double SpeedMps,
    DateTimeOffset ReceivedAt)
{
    public bool Running => (Status & 0x0001) != 0;
    public bool Fault => (Status & 0x0002) != 0;
}

static class PlcFrame
{
    private const int HeaderSize = 6;
    private const int PayloadSize = 12;

    public static async Task<Telemetry?> ReadAsync(
        Stream stream, CancellationToken ct)
    {
        byte[] header = new byte[HeaderSize];

        // 先读一个字节，从而区分正常 EOF 与不完整报文。
        int n = await stream.ReadAsync(header.AsMemory(0, 1), ct);
        if (n == 0) return null;

        // .NET 8/10：不足指定字节数时继续读取；提前 EOF 会抛异常。
        await stream.ReadExactlyAsync(header.AsMemory(1), ct);

        if (header[0] != 0xAA || header[1] != 0x55)
            throw new InvalidDataException("Invalid magic.");
        if (header[2] != 1 || header[3] != 1)
            throw new InvalidDataException("Unsupported version or type.");

        int length = BinaryPrimitives.ReadUInt16BigEndian(header.AsSpan(4));
        // 在分配载荷缓冲区前校验长度，防止错误长度和无界分配。
        if (length != PayloadSize)
            throw new InvalidDataException($"Unexpected length: {length}");

        byte[] payload = new byte[length];
        await stream.ReadExactlyAsync(payload.AsMemory(), ct);
        return DecodePayload(payload);
    }

    private static Telemetry DecodePayload(ReadOnlySpan<byte> p)
    {
        // 注意：这里的偏移相对载荷起点，而不是整条报文。
        ushort id = BinaryPrimitives.ReadUInt16BigEndian(p[0..2]);
        uint seq = BinaryPrimitives.ReadUInt32BigEndian(p[2..6]);
        ushort status = BinaryPrimitives.ReadUInt16BigEndian(p[6..8]);
        short temp = BinaryPrimitives.ReadInt16BigEndian(p[8..10]);
        ushort speed = BinaryPrimitives.ReadUInt16BigEndian(p[10..12]);

        return new Telemetry(id, seq, status,
            temp / 10.0, speed / 1000.0, DateTimeOffset.UtcNow);
    }

    public static byte[] Encode(ushort id, uint seq, ushort status,
        short temperatureRaw, ushort speedRaw)
    {
        byte[] frame = new byte[HeaderSize + PayloadSize];
        frame[0] = 0xAA;
        frame[1] = 0x55;
        frame[2] = 1;
        frame[3] = 1;
        BinaryPrimitives.WriteUInt16BigEndian(frame.AsSpan(4), PayloadSize);
        BinaryPrimitives.WriteUInt16BigEndian(frame.AsSpan(6), id);
        BinaryPrimitives.WriteUInt32BigEndian(frame.AsSpan(8), seq);
        BinaryPrimitives.WriteUInt16BigEndian(frame.AsSpan(12), status);
        BinaryPrimitives.WriteInt16BigEndian(frame.AsSpan(14), temperatureRaw);
        BinaryPrimitives.WriteUInt16BigEndian(frame.AsSpan(16), speedRaw);
        return frame;
    }
}

sealed class ShortReadStream : MemoryStream
{
    public ShortReadStream(byte[] data) : base(data) { }

    public override ValueTask<int> ReadAsync(
        Memory<byte> buffer, CancellationToken cancellationToken = default)
    {
        return base.ReadAsync(buffer[..Math.Min(buffer.Length, 3)],
            cancellationToken);
    }
}
```

### 4.1 启动与测试

打开第一个终端：

```powershell
dotnet run -- server
```

打开第二个终端（同一项目目录）：

```powershell
dotnet run -- client
```

服务端预期输出（省略连接日志，数字显示可能受本机区域设置影响）：

```text
Device=1, Seq=42, Running=True, Fault=False, Temp=36.5 C, Speed=1.250 m/s
Device=1, Seq=43, Running=True, Fault=False, Temp=37.0 C, Speed=1.300 m/s
Device=1, Seq=44, Running=False, Fault=False, Temp=36.8 C, Speed=0.000 m/s
```

运行不依赖网络的自测：

```powershell
dotnet run -- test
```

预期输出：

```text
PASS: known hex vector
PASS: first frame
PASS: second frame / signed value
PASS: clean EOF
PASS: truncated frame
PASS: invalid length
```

说明：TCP 模拟端分两次发送和合并发送并不能保证接收端一定看到相同的分段，因此自测中另外使用限制读取长度的流来验证短读处理。以上输出为预期结果，实际输出以本机运行结果为准。

### 4.2 代码为什么可以处理拆包、粘包？

`ReadExactlyAsync` 只消费指定数量的字节，并在短读时继续等待，不会将后续帧的字节读进当前指定长度的缓冲区。读满固定头部后，程序先校验版本和载荷长度，再读取完整载荷，然后开始下一轮读取。网络流中剩余的字节自然归属于后续报文。

如果连接在报文中途断开，`ReadExactlyAsync` 会抛出 `EndOfStreamException`。如果报文格式非法或超时，示例直接关闭该连接，避免继续使用已经不确定帧边界的字节流。需要重新同步的项目则应根据正式协议实现可靠且有界的同步策略。

## 5. 工业通信工程中需要注意的问题

示例刻意只处理遥测接收与解析。真正的服务端还需要关注连接生命周期、数据质量及异常恢复。

| 问题 | 工程处理思路 |
| --- | --- |
| 连接断开 | 按连接角色安排重连，采用退避和取消机制；服务端继续监听 |
| 长时间没有数据 | 设置与业务周期匹配的超时或应用层心跳，标记设备数据过期 |
| 数据重复 | TCP 不等于跨连接业务去重；依据设备、会话及序号等约定去重 |
| 数据遗漏 | 使用序号发现异常，考虑重启、回绕与补传约定 |
| 报文非法 | 校验版本、类型、长度、字段范围，限制缓冲区，记录受限日志 |
| 并发设备 | 每连接独立组帧状态；限制连接数及资源，避免无界任务 |
| 数据库写入较慢 | 使用有界队列和明确的背压、缓存或丢弃策略 |
| 设备时间 | 区分采样时间、接收时间和数据库写入时间；统一时间基准 |
| 网络安全 | 工控网络分区、最小权限、受控接入；按设备能力采用认证与加密 |

TCP 的可靠性不保证应用程序始终在线，也不保证数据已经持久化。断线后可能存在尚未处理的消息；TCP ACK、心跳及业务确认是不同层次的概念。示例中的序号只是会话内示意，设备重启与序号回绕未实现；示例也没有设备采样时间，`ReceivedAt` 只表示服务端接收时间。

服务端应该把通信异常与设备自身的运行故障区分开：没有收到最新状态不等同于设备已经停止，也不意味着设备一定仍在运行。

### 5.1 现场联调前的接口清单

拿到真实 PLC 的接口文档后，至少确认以下信息：

- PLC 型号、通信功能是否支持、网络拓扑、连接发起方、IP 与端口。
- 报文结构、长度字段定义、字节偏移、整数符号、大小端、浮点数与字顺序。
- 状态位含义、单位、缩放系数、无效值、数据上报周期、采样时间及序号规则。
- 心跳、重连、业务确认、补传、身份校验，以及报文异常的处理约定。

没有这些资料时，无法可靠地从一串十六进制推断出全部业务字段。教学报文只能帮助理解解析方法，不能直接作为设备接口使用。

## 6. 与 .NET、MQTT 和 TimescaleDB 的关系

在此前的 [.NET 应用架构](/posts/dotnet-application-architecture/)、[MQTT](/posts/dotnet-mqtt/) 和 [TimescaleDB](/posts/timescaledb-industrial-iot/) 文章中，讨论了应用、消息分发与存储。PLC 是现场数据与控制逻辑的来源，TCP 是本篇讨论的传输方式，.NET 则负责通信适配及业务处理。

```mermaid
flowchart LR
    A[传感器与设备] --> B[PLC]
    B -->|TCP 遥测报文| C[.NET 边缘程序 / 采集服务]
    C -->|直接写入| E[(TimescaleDB)]
    C -. 可选 MQTT 发布 .-> D[MQTT Broker]
    D -. 订阅 .-> F[后端 Worker Service]
    F --> E
    E --> G[ASP.NET Core Web API]
    G --> H[监控界面]
```

这里展示两种可选的数据路径：采集服务直接写入数据库，或通过 MQTT 解耦采集与后端处理。它们不是必须同时启用的两条写入链路，否则可能产生重复数据。若设备不能直接发送本文形式的 TCP 数据，则需由支持相应现场接口的采集组件完成适配。

实际 .NET 工程可以把通信代码组织为：

```text
IndustrialIoT.Worker/
├── Communication/
│   ├── PlcTcpReceiver.cs
│   └── PlcFrameCodec.cs
├── Models/
│   └── DeviceTelemetry.cs
├── Services/
│   └── TelemetryIngestionService.cs
└── Workers/
    └── PlcReceiverWorker.cs
```

`PlcReceiverWorker` 管理监听与停止；`PlcTcpReceiver` 负责连接和组帧；`PlcFrameCodec` 负责纯字节解析；`TelemetryIngestionService` 负责业务校验与写入。解析器独立于网络及数据库，可以直接使用报文测试向量进行单元测试。

## 7. 总结

对于工业软件后端开发者，现阶段需要掌握的是 PLC 的职责与数据来源、TCP 的连接和字节流模型，以及如何按照正式报文文档完成字段解析。

掌握本文中的六项能力即可：理解 PLC 扫描周期，区分现场控制与上位系统，判断 TCP 连接角色，正确处理报文边界，理解字节序与状态位，使用 C# 将原始字节转换为结构化遥测数据。

不需要为了开发普通工业数据采集服务而系统学习梯形图、PLC 硬件选型或全部工业通信协议。后续遇到具体项目的设备类型和接口规范时，再做针对性学习。

## 参考资料

- [PLC Scan Cycle — PLCTalk 教材](https://www.plctalk.net/textbook/programmable-logic-controllers/the-plc-scan-cycle/)
- [RFC 9293 — Transmission Control Protocol，尤其是 3.7 Segmentation](https://www.rfc-editor.org/rfc/rfc9293.html#section-3.7)
- [Microsoft Learn — Use TcpClient and TcpListener](https://learn.microsoft.com/en-us/dotnet/fundamentals/networking/sockets/tcp-classes)
- [Microsoft Learn — Stream.ReadExactlyAsync (.NET 8)](https://learn.microsoft.com/en-us/dotnet/api/system.io.stream.readexactlyasync?view=net-8.0)
- [Microsoft Learn — BinaryPrimitives (.NET 10)](https://learn.microsoft.com/en-us/dotnet/api/system.buffers.binary.binaryprimitives?view=net-10.0)
