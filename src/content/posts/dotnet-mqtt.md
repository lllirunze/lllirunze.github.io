---
title: MQTT 协议原理与工业物联网中的 .NET 实践
published: 2026-12-07
description: '从发布订阅、QoS 与会话机制出发，用 Mosquitto、MQTTX 和 .NET 10 完成工业设备遥测的本地实验。'
image: '../../assets/images/posts/mqtt/mqtt-broker.webp'
tags: ['mqtt', 'iot', 'dotnet', 'c-sharp']
category: 'Development'
draft: false
lang: 'zh-CN'
---

在工业自动化系统中，堆取料机、装船机、皮带输送机等机械设备会持续产生运行状态、传感器测量值、生产进度和故障报警。设备产生数据只是第一步，如何将这些数据稳定地传递给监控、调度和数据分析系统，才是工业软件通信架构需要解决的问题。

如果每个业务系统都直接连接现场设备，不仅会增加设备的通信负担，也会使系统之间形成复杂的依赖关系。MQTT 提供了一种不同的思路：设备与业务系统通过消息代理交换数据，生产者不必知道消费者的具体实现。

本文以 MQTT 5.0 为协议基础，以 C# / .NET 10 和 MQTTnet 5.x 为开发环境，结合一个虚拟堆取料机的数据采集场景，讨论 MQTT 的设计原理、核心机制、工业应用以及实际开发与测试方法。

## MQTT 的定位与设计思想

MQTT（Message Queuing Telemetry Transport，常见历史展开名称）是一种轻量级消息通信协议，主要采用发布与订阅（Publish/Subscribe）模型。它起源于远程遥测场景，现已成为物联网中广泛使用的开放标准。常见协议版本为 MQTT 3.1.1 和 MQTT 5.0。

MQTT 通常运行于 TCP 之上，也可以借助 WebSocket 或 TLS 传输。其设计目标包括较低的报文开销、持久连接、异步消息分发以及不同等级的消息交付可靠性。

MQTT 本身是一种协议，并不是某个具体的软件，也不是数据库、PLC 控制协议或者实时控制系统。

| 技术或软件 | 职责 |
| --- | --- |
| MQTT | 定义消息通信规则 |
| EMQX / Mosquitto | 实现 MQTT 消息代理服务 |
| MQTTnet | .NET 中用于实现 MQTT 通信的程序库 |
| MQTTX | 用于连接、发布、订阅和调试的客户端工具 |
| PostgreSQL / TimescaleDB | 持久化业务数据与时序数据 |

类似于 HTTP 与 Web 服务器的关系，MQTT 定义通信规范，Broker 软件则实现相应的服务能力。

### 发布订阅架构

MQTT 包含以下核心角色：

| 角色 | 职责 |
| --- | --- |
| Client | 与 Broker 建立连接的客户端 |
| Publisher | 将消息发送给 Broker 的客户端角色 |
| Subscriber | 向 Broker 注册订阅并接收消息的客户端角色 |
| Broker | 管理连接、订阅、权限及消息分发的服务端 |

```mermaid
flowchart LR
    A[堆取料机边缘程序] -->|发布遥测| B[MQTT Broker]
    C[装船机边缘程序] -->|发布状态| B
    B -->|消息转发| D[设备监控系统]
    B -->|消息转发| E[生产调度系统]
    B -->|消息转发| F[时序数据采集服务]
```

发布者与订阅者无需直接建立连接。Broker 根据订阅过滤器匹配消息，并将数据传递给相应客户端。

发布与订阅不是互斥的身份：同一客户端既可以发布自身状态，也可以订阅其他系统发来的业务消息。

这种架构使生产者与消费者在地址、实现和扩展方式上解耦。但它并不意味着完全没有时间依赖：普通非保留消息如果没有匹配的在线订阅或符合条件的持久会话，可能不会被后续上线的客户端收到。

### MQTT 与 HTTP

| 对比维度 | HTTP API | MQTT |
| --- | --- | --- |
| 典型交互模型 | 请求与响应 | 发布与订阅 |
| 连接 | 可复用连接 | 通常维持长连接 |
| 数据获取 | 查询、轮询或其他推送机制 | Broker 主动分发匹配消息 |
| 多消费者 | 通常需要额外设计 | 原生支持多个订阅者 |
| 交付机制 | 由业务应用设计 | 内置 QoS，业务可靠性仍需额外设计 |
| 适用场景 | 用户操作、业务查询、管理接口 | 设备遥测、状态变化、事件通知 |

在实际工业系统中，两者通常共存。例如前端通过 HTTP 查询历史生产记录，而后端通过 MQTT 持续接收设备数据。

## MQTT 消息模型

### Topic：消息主题

Topic 是消息的逻辑路由标识，而不是实际的文件路径或数据库表。发布者向具体 Topic 发送消息，订阅者通过 Topic Filter（主题过滤器）选择感兴趣的数据。

本文统一使用以下教学命名结构：

```text
factory/demo/sr001/telemetry
```

| 层级 | 含义 |
| --- | --- |
| `factory` | 工业业务命名空间 |
| `demo` | 虚拟测试站点 |
| `sr001` | 堆取料机编号 |
| `telemetry` | 遥测数据类型 |

Topic 区分大小写，通常无需预先创建，但发布与订阅权限可能受到 Broker 配置限制。

### Payload：消息载荷

Payload 是承载业务数据的字节序列。MQTT 不强制使用 JSON；也可以使用文本、Protobuf、MessagePack 或自定义二进制协议。JSON 便于调试，因此本文统一采用 JSON。

Topic：`factory/demo/sr001/telemetry`

```json
{
  "messageId": "4f020ed2-8545-47d4-98c3-7a8c1a77fa60",
  "deviceId": "sr001",
  "timestamp": "2026-12-07T02:30:00Z",
  "motorTemperature": 65.2,
  "motorSpeed": 1450,
  "status": "Running"
}
```

其中 `messageId` 用于业务追踪和去重，`timestamp` 表示设备采集时间（建议统一 UTC），其余字段描述设备运行状态。具体单位和枚举应由双方约定，例如温度使用摄氏度、转速使用 RPM。

### 通配符订阅

| 过滤器 | 匹配含义 |
| --- | --- |
| `factory/demo/sr001/telemetry` | 指定设备的遥测数据 |
| `factory/demo/+/telemetry` | 测试站点全部设备的遥测数据 |
| `factory/demo/sr001/#` | 指定设备主题及其所有下级主题 |
| `factory/demo/#` | 测试站点下的全部消息 |

`+` 匹配一个完整层级，`#` 匹配零个或多个层级且只能位于过滤器末尾。通配符仅用于订阅，不能作为发布主题的一部分。以通配符开头的过滤器不会自动匹配以 `$` 开头的系统主题，例如 `$SYS/#` 需要单独订阅。

## 协议报文与通信过程

MQTT 控制报文由固定报头、按报文类型存在的可变报头和载荷组成。固定报头包含报文类型、标志以及剩余长度（可变长度编码）。并非所有报文都有载荷。

| 报文 | 作用 |
| --- | --- |
| CONNECT / CONNACK | 建立 MQTT 会话并确认结果 |
| SUBSCRIBE / SUBACK | 注册订阅并返回订阅结果 |
| PUBLISH | 传递应用消息 |
| PUBACK | QoS 1 确认 |
| PUBREC / PUBREL / PUBCOMP | QoS 2 交互 |
| UNSUBSCRIBE / UNSUBACK | 取消订阅并确认 |
| PINGREQ / PINGRESP | 检查连接活性 |
| DISCONNECT | 结束 MQTT 连接 |
| AUTH | MQTT 5.0 增强认证交互 |

下面以 QoS 1 为例，展示两个客户端通过 Broker 交换消息的典型过程。

```mermaid
sequenceDiagram
    participant D as 设备客户端
    participant B as Broker
    participant S as 后端客户端
    D->>B: CONNECT
    B-->>D: CONNACK
    S->>B: CONNECT
    B-->>S: CONNACK
    S->>B: SUBSCRIBE
    B-->>S: SUBACK
    D->>B: PUBLISH (QoS 1)
    B-->>D: PUBACK
    B->>S: PUBLISH (QoS 1)
    S-->>B: PUBACK
```

图中两个 QoS 1 确认过程是独立的，实际转发与发布确认的先后顺序不必与示意图完全一致。发布者收到 PUBACK 并不能证明订阅者已经完成数据库写入或其他业务操作。

## 核心通信机制

### QoS：消息服务质量

QoS 定义单次 MQTT 消息交付的可靠性级别。

| 等级 | 语义 | 报文交互 | 典型应用 |
| --- | --- | --- | --- |
| QoS 0 | 最多一次 | PUBLISH | 可容忍个别丢失的高频遥测 |
| QoS 1 | 至少一次 | PUBLISH、PUBACK | 状态变化、报警、重要业务事件 |
| QoS 2 | 恰好一次 | PUBLISH、PUBREC、PUBREL、PUBCOMP | 对协议层重复交付敏感的场景 |

QoS 0 不要求 MQTT 层确认；QoS 1 可能产生重复消息；QoS 2 通过额外的协议状态和握手避免同一次协议交付重复。QoS 1/2 在会话恢复等条件下支持未完成交付的重传，并非承诺无限期存储或任何故障下都绝不丢失。

发布者到 Broker 和 Broker 到订阅者分别执行交付流程。例如发布 QoS 1，订阅者最多接受 QoS 0，则通常以 QoS 0 向该订阅者分发；订阅请求的 QoS 也可能被服务端降低。

QoS 2 不等于端到端业务的 Exactly Once。如果设备重新发送同一个业务事件，或者消费者在写库成功后崩溃，业务层仍需要使用稳定的 `messageId` 和唯一约束等机制保证幂等性。

### Retain：保留消息

设备状态可能长时间不发生变化。如果监控系统在状态发布后才启动，普通订阅可能需要等待下一条消息才能获得状态。

设置 Retain 后，Broker 可以将该 Topic 的最新保留消息提供给新的匹配订阅者（具体也受订阅选项和消息过期设置影响）。例如设备发布 `factory/demo/sr001/status`，载荷为 `{"status":"Running"}`，Retain 为 true。

Retain 适合状态快照和配置快照，但不是历史消息库。向相同 Topic 发布零长度载荷且 Retain 为 true 可以删除已有保留消息；普通非 Retain 消息不会自动覆盖已有保留消息。对于一次性任务指令，不应将 Retain 当作离线任务队列使用。

### Keep Alive 与 LWT

Keep Alive 是连接活性检测机制。当客户端在约定时间内没有发送其他控制报文时，可发送 PINGREQ 并等待 PINGRESP。对于非零 Keep Alive，在服务端未收到报文超过该间隔的 1.5 倍时，协议要求关闭连接（MQTT 5.0 还允许服务端在连接确认中指定 Keep Alive）。

LWT（Last Will and Testament，遗嘱消息）则是在连接时预先声明的消息。异常断线被 Broker 检测后，Broker 可按配置发布遗嘱。

例如，在 `factory/demo/sr001/availability` 上维护 `online: true/false`。客户端上线时主动发布在线状态，异常断线时由 Broker 发布离线遗嘱，正常退出时则主动发布离线状态并断开连接。遗嘱的发布还可能受 Will Delay 等设置影响。

这里的在线状态代表 MQTT 通信可用性，并不能直接推断机械设备停止运行，也不能替代工业安全联锁。

### Session：会话与离线消息

MQTT 5.0 使用 Clean Start 和 Session Expiry Interval 管理会话生命周期。前者决定是否丢弃已有会话并重新开始，后者决定连接关闭后会话保留多久。MQTT 3.1.1 中的相关机制是 Clean Session。

使用稳定的 Client ID、非零会话保留时间以及合适的 Clean Start 设置，可以恢复订阅和符合条件的离线 QoS 1/2 消息。实际恢复还依赖 Broker 的队列限制、持久化能力和消息过期时间。

Message Expiry Interval 则用于限制消息自身的有效期。过期的业务数据或任务通知不应该继续被当成当前有效数据处理。

### MQTT 5.0 的其他能力

MQTT 5.0 还支持更加丰富的原因码、User Properties、Topic Alias、共享订阅、Receive Maximum，以及 Response Topic 和 Correlation Data 等属性。

共享订阅能够在同一消费组的多个客户端之间分配匹配消息；Response Topic 与 Correlation Data 可以帮助实现请求响应式交互，但实际超时、重试和业务结果仍需应用层定义。

## 工业物联网中的 MQTT 架构

现场机械设备的传感器和执行机构通常连接到 PLC 或工业控制器。边缘程序通过 OPC UA、Modbus 或其他现场协议采集数据，完成格式转换、质量标记和必要的预处理后发布 MQTT 消息。支持 MQTT 的控制器也可能直接连接 Broker。

```mermaid
flowchart LR
    A[传感器和机械设备] --> B[PLC / 工业控制器]
    B -->|OPC UA / Modbus| C[边缘程序]
    C -->|MQTT| D[Broker]
    D --> E[.NET 采集服务]
    E --> F[(TimescaleDB)]
    D --> G[监控与调度服务]
    G --> H[业务前端]
```

边缘层负责接触现场设备，Broker 负责消息传输，业务层负责解释消息、处理业务逻辑并持久化数据。上述架构是教学示例，并不代表某个具体公司的实际系统设计。

### 主题分类与工程约定

| Topic | 用途 | 示例 QoS | Retain 建议 |
| --- | --- | --- | --- |
| `factory/demo/sr001/telemetry` | 高频遥测 | 0 或 1 | 否 |
| `factory/demo/sr001/status` | 运行状态快照 | 1 | 是 |
| `factory/demo/sr001/alarm` | 报警事件 | 1 | 否 |
| `factory/demo/sr001/availability` | 通信在线状态 | 1 | 是 |
| `factory/demo/sr001/command` | 业务任务通知或指令 | 1 | 否 |
| `factory/demo/sr001/ack` | 业务执行结果 | 1 | 否 |

这些只是设计示例。遥测是否允许丢失、报警是否需要单独持久化以及状态是否适合保留，都应根据业务约束确定。对于命令类消息，还应设置业务编号、有效期、权限校验与执行确认。

PLC 实时闭环控制、急停、安全联锁等必须由符合现场安全要求的控制系统实现，不能依赖通用 MQTT 消息到达时间作为安全保障。本文代码仅处理虚拟遥测，不向实际设备发送控制指令。

## 使用 Docker 部署本地 MQTT Broker

常见 Broker 包括 Eclipse Mosquitto、EMQX、HiveMQ 等。本地开发使用 Mosquitto 2.x 即可完成协议实验；生产环境则需要评估集群、持久化、运维、安全和容量等需求。

### 创建配置文件

Windows PowerShell：

```powershell
New-Item -ItemType Directory -Force mqtt-lab
Set-Location mqtt-lab
@"
listener 1883
allow_anonymous true
"@ | Set-Content -Encoding ascii mosquitto.conf
```

### 启动容器

```powershell
docker run -d `
  --name mqtt-lab-broker `
  --restart unless-stopped `
  -p 127.0.0.1:1883:1883 `
  --mount "type=bind,source=$($PWD.Path)/mosquitto.conf,target=/mosquitto/config/mosquitto.conf,readonly" `
  eclipse-mosquitto:2
```

```powershell
docker ps --filter name=mqtt-lab-broker
docker logs mqtt-lab-broker
Test-NetConnection 127.0.0.1 -Port 1883
```

此处仅向本机回环地址映射端口并允许匿名认证，适用于隔离的本地学习环境，不能直接用于生产部署。本示例也没有启用跨 Broker 重启的消息持久化。若本机已有 Broker 占用 1883，避免重复部署，或改用其他本地端口并同步修改客户端配置。

常见端口：1883 为普通 MQTT TCP，8883 为 TLS 加密 MQTT；WebSocket 端口由具体服务配置决定。

停止与恢复容器分别使用 `docker stop mqtt-lab-broker`、`docker start mqtt-lab-broker`，退出 PowerShell 不会停止以 `-d` 启动的容器。

## MQTTX：消息调试与模拟测试

MQTTX 是 EMQ 提供的跨平台 MQTT 客户端工具，可以将其理解为 MQTT 领域中类似 Postman 的调试工具。它本身不是 Broker，而是连接到 Broker 的客户端。

官方网站：[https://mqttx.app/](https://mqttx.app/)。本文采用 MQTTX Desktop，因为浏览器版使用 WebSocket，不能直接连接本实验的纯 TCP 监听端口。

### 建立两个客户端连接

| 配置项 | Device Simulator | Backend Simulator |
| --- | --- | --- |
| Host | 127.0.0.1 | 127.0.0.1 |
| Port | 1883 | 1883 |
| Protocol | mqtt:// | mqtt:// |
| MQTT Version | 5.0 | 5.0 |
| Client ID | mqttx-device | mqttx-backend |
| Username / Password | 留空 | 留空 |
| Keep Alive | 60 秒 | 60 秒 |

先在 Backend Simulator 中新建订阅，Topic Filter 为 `factory/demo/+/telemetry`，QoS 为 1。

然后在 Device Simulator 中发布消息，Topic 为 `factory/demo/sr001/telemetry`，QoS 为 1，Retain 关闭，载荷格式选择 JSON，使用第 2.2 节的示例数据。

预期 Backend Simulator 能够接收到相应消息。若将发布主题改为 `factory/demo/sr001/status`，原订阅将不匹配该消息。

![mqttx](../../assets/images/posts/mqtt/mqttx.webp)

### 常用测试场景

| 实验 | 操作 | 预期现象 |
| --- | --- | --- |
| 主题匹配 | 订阅 `factory/demo/+/telemetry`，发布 sr001 和 sr002 的遥测 | 两条均可接收 |
| 主题不匹配 | 发布 status | 遥测订阅不接收 |
| Retain | 发布保留状态后创建新状态订阅 | 立即收到保留状态 |
| 删除 Retain | 向状态主题发布零长度保留消息 | 后续新订阅不再获得该快照 |
| LWT | 为测试客户端设置遗嘱，异常终止连接，等待 Broker 检测断线 | 在线的观察客户端收到遗嘱 |
| Client ID 冲突 | 两个客户端使用相同 ID | 后连接可能使原连接断开 |

普通正常断开操作不适合验证异常遗嘱；普通连续发送也不能保证观察到 QoS 1 重复，重复交付需要合适的故障条件。

## C# / .NET 10：发布与订阅编程

.NET 开发中可以使用 MQTTnet 封装 MQTT 报文与网络通信，无需自行实现底层协议。

本文固定 MQTTnet `5.2.0.1603`，该 NuGet 包支持 `net10.0`。MQTTnet 5.x 中使用 `MqttClientFactory`，一些旧版文章中的 `MqttFactory` 或 `MQTTnet.Client` 命名空间不应直接混用。若项目已经固定其他版本，应以实际 PackageReference 为准。

### 创建项目并安装依赖

```powershell
dotnet --list-sdks
dotnet new console -n MqttLab -f net10.0
cd MqttLab
dotnet add package MQTTnet --version 5.2.0.1603
```

本节各完整示例均可独立替换 `Program.cs`，无需将所有代码块拼接到同一个文件。后续也可以复制项目分别运行发布者与订阅者。

### 建立 MQTT 连接

```csharp
using MQTTnet;
using MQTTnet.Formatter;

var factory = new MqttClientFactory();
using var client = factory.CreateMqttClient();

var options = new MqttClientOptionsBuilder()
    .WithTcpServer("127.0.0.1", 1883)
    .WithClientId("dotnet-connect-lab")
    .WithProtocolVersion(MqttProtocolVersion.V500)
    .WithKeepAlivePeriod(TimeSpan.FromSeconds(60))
    .WithCleanSession(true)
    .Build();

using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
var result = await client.ConnectAsync(options, timeout.Token);
Console.WriteLine($"Connect result: {result.ResultCode}");

if (client.IsConnected)
    await client.DisconnectAsync();
```

`MqttClientFactory` 负责创建客户端实例，`MqttClientOptionsBuilder` 描述连接参数，`ConnectAsync` 发起 MQTT 连接。这里显式使用 MQTT 5.0；MQTTnet 的 `WithCleanSession(true)` 在该版本协议下对应 Clean Start。实验使用临时会话，不依赖离线消息恢复。

### Publish：发布设备遥测数据

以下是独立的发布者程序。它通过 JSON 序列化构建数据，并将消息发布至本地 Broker。

```csharp
using System.Text.Json;
using MQTTnet;
using MQTTnet.Formatter;
using MQTTnet.Protocol;

var factory = new MqttClientFactory();
using var client = factory.CreateMqttClient();

var options = new MqttClientOptionsBuilder()
    .WithTcpServer("127.0.0.1", 1883)
    .WithClientId("dotnet-device-sr001")
    .WithProtocolVersion(MqttProtocolVersion.V500)
    .WithCleanSession(true)
    .Build();

using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
await client.ConnectAsync(options, timeout.Token);
if (!client.IsConnected)
    throw new InvalidOperationException("MQTT connection failed.");

var telemetry = new
{
    messageId = Guid.NewGuid().ToString(),
    deviceId = "sr001",
    timestamp = DateTimeOffset.UtcNow,
    motorTemperature = 65.2,
    motorSpeed = 1450,
    status = "Running"
};

var message = new MqttApplicationMessageBuilder()
    .WithTopic("factory/demo/sr001/telemetry")
    .WithPayload(JsonSerializer.Serialize(telemetry))
    .WithQualityOfServiceLevel(MqttQualityOfServiceLevel.AtLeastOnce)
    .WithRetainFlag(false)
    .Build();

var result = await client.PublishAsync(message, timeout.Token);
Console.WriteLine($"Publish result: {result.ReasonCode}");
if (!result.IsSuccess)
    throw new InvalidOperationException($"Publish failed: {result.ReasonCode}");

await client.DisconnectAsync();
```

运行之前，先在 MQTTX 中订阅 `factory/demo/+/telemetry`，然后执行：

```powershell
dotnet run
```

预期 MQTTX 会收到 JSON。`WithQualityOfServiceLevel` 设置 QoS，`WithRetainFlag` 决定是否保留消息；`PublishAsync` 的结果用于判断协议交付状态。MQTT 5.0 中 NoMatchingSubscribers 也可能表示发布本身成功，但没有匹配订阅者，并不意味着业务已完成。

### Subscribe：订阅并反序列化消息

以下是独立的订阅者程序。它注册消息回调、订阅遥测主题并将 JSON 转换为强类型对象。

```csharp
using System.Text.Json;
using MQTTnet;
using MQTTnet.Formatter;
using MQTTnet.Protocol;

var factory = new MqttClientFactory();
using var client = factory.CreateMqttClient();

var options = new MqttClientOptionsBuilder()
    .WithTcpServer("127.0.0.1", 1883)
    .WithClientId("dotnet-backend-lab")
    .WithProtocolVersion(MqttProtocolVersion.V500)
    .WithCleanSession(true)
    .Build();

var jsonOptions = new JsonSerializerOptions(JsonSerializerDefaults.Web);

// 必须先注册回调，再建立订阅，避免漏处理立即到达的消息。
client.ApplicationMessageReceivedAsync += args =>
{
    var message = args.ApplicationMessage;
    var payload = message.ConvertPayloadToString();

    try
    {
        if (string.IsNullOrWhiteSpace(payload))
            throw new JsonException("Empty payload.");

        var data = JsonSerializer.Deserialize<DeviceTelemetry>(payload, jsonOptions)
            ?? throw new JsonException("Invalid telemetry.");

        if (string.IsNullOrWhiteSpace(data.MessageId) ||
            string.IsNullOrWhiteSpace(data.DeviceId) ||
            data.Timestamp == default ||
            !double.IsFinite(data.MotorTemperature) || data.MotorSpeed < 0)
            throw new JsonException("Telemetry validation failed.");

        Console.WriteLine($"[{message.Topic}] {data.DeviceId}: " +
            $"{data.MotorTemperature} °C, {data.MotorSpeed} RPM, {data.Status}");
    }
    catch (JsonException ex)
    {
        Console.Error.WriteLine($"Invalid message: {ex.Message}");
    }

    return Task.CompletedTask;
};

using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
await client.ConnectAsync(options, timeout.Token);
if (!client.IsConnected)
    throw new InvalidOperationException("MQTT connection failed.");

var subscribeOptions = factory.CreateSubscribeOptionsBuilder()
    .WithTopicFilter(filter => filter
        .WithTopic("factory/demo/+/telemetry")
        .WithQualityOfServiceLevel(MqttQualityOfServiceLevel.AtLeastOnce))
    .Build();

var response = await client.SubscribeAsync(subscribeOptions, timeout.Token);
foreach (var item in response.Items)
{
    Console.WriteLine($"Subscribe result: {item.ResultCode}");
    if ((int)item.ResultCode >= 128)
        throw new InvalidOperationException($"Subscription rejected: {item.ResultCode}");
}

Console.WriteLine("Listening. Press Enter to exit.");
Console.ReadLine();
await client.DisconnectAsync();

public sealed record DeviceTelemetry(
    string MessageId,
    string DeviceId,
    DateTimeOffset Timestamp,
    double MotorTemperature,
    int MotorSpeed,
    string Status);
```

运行后，在 MQTTX 中向 `factory/demo/sr001/telemetry` 发布第 2.2 节的示例 JSON。预期控制台输出如下：

```text
[factory/demo/sr001/telemetry] sr001: 65.2 °C, 1450 RPM, Running
```

这里的 `JsonSerializerDefaults.Web` 支持常见 camelCase JSON 命名。回调先读取 Topic 与 Payload，再完成反序列化及基本校验。示例故意将非法消息记录后正常返回，不保证其重新投递；正式系统还需要字段完整性、Topic 与 deviceId 一致性、测量值范围和异常数据处置等规则。

### Unsubscribe：取消订阅

在客户端已经连接且完成订阅的前提下，可以使用下面的代码取消对应过滤器：

```csharp
var unsubscribeOptions = factory.CreateUnsubscribeOptionsBuilder()
    .WithTopicFilter("factory/demo/+/telemetry")
    .Build();

var unsubscribeResult = await client.UnsubscribeAsync(unsubscribeOptions);
foreach (var item in unsubscribeResult.Items)
    Console.WriteLine($"Unsubscribe result: {item.ResultCode}");
```

这是一段用于插入订阅者程序的局部代码，不是独立的 `Program.cs`。取消订阅应检查返回结果；已经在传输或处理中的消息不一定会被撤销。

## .NET 后端的长期运行方式

前面的控制台程序用于学习基础 API。正式服务通常将 MQTT Client 生命周期托管在 .NET Worker Service 或 ASP.NET Core 的 `BackgroundService` 中，而不是为每条消息或每次 HTTP 请求重新连接 Broker。

一个简化的后台订阅服务如下。它通过单一循环管理连接，断开后等待并重新连接、重新订阅。这里采用临时会话，只用于演示生命周期管理，不保证断线期间的消息不丢失。

创建独立 Worker 项目：

```powershell
dotnet new worker -n MqttWorker -f net10.0
cd MqttWorker
dotnet add package MQTTnet --version 5.2.0.1603
```

保留模板 `Program.cs` 中的 `builder.Services.AddHostedService<Worker>()`，将 `Worker.cs` 替换为以下代码：

```csharp
using MQTTnet;
using MQTTnet.Formatter;
using MQTTnet.Protocol;

namespace MqttWorker;

public sealed class Worker(ILogger<Worker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var factory = new MqttClientFactory();
        using var client = factory.CreateMqttClient();

        var options = new MqttClientOptionsBuilder()
            .WithTcpServer("127.0.0.1", 1883)
            .WithClientId("dotnet-worker-lab")
            .WithProtocolVersion(MqttProtocolVersion.V500)
            .WithCleanSession(true)
            .Build();

        var subscriptions = factory.CreateSubscribeOptionsBuilder()
            .WithTopicFilter(f => f.WithTopic("factory/demo/+/telemetry")
                .WithQualityOfServiceLevel(MqttQualityOfServiceLevel.AtLeastOnce))
            .Build();

        client.ApplicationMessageReceivedAsync += args =>
        {
            logger.LogInformation("MQTT message received: {Topic}",
                args.ApplicationMessage.Topic);
            // 在此接入经过校验的业务处理管道。
            return Task.CompletedTask;
        };

        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                try
                {
                    if (!client.IsConnected)
                    {
                        using var timeout = CancellationTokenSource
                            .CreateLinkedTokenSource(stoppingToken);
                        timeout.CancelAfter(TimeSpan.FromSeconds(10));

                        await client.ConnectAsync(options, timeout.Token);
                        if (!client.IsConnected)
                            throw new InvalidOperationException("Connection rejected.");

                        var result = await client.SubscribeAsync(subscriptions, timeout.Token);
                        if (result.Items.Any(x => (int)x.ResultCode >= 128))
                            throw new InvalidOperationException("Subscription rejected.");

                        logger.LogInformation("MQTT connected and subscribed.");
                    }
                }
                catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
                {
                    logger.LogWarning(ex, "MQTT connection or subscription failed.");
                    // 若连接成功但订阅失败，关闭当前连接，确保下一轮重试订阅。
                    if (client.IsConnected)
                    {
                        try
                        {
                            using var cleanup = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                            await client.DisconnectAsync(
                                factory.CreateClientDisconnectOptionsBuilder().Build(), cleanup.Token);
                        }
                        catch (Exception cleanupError)
                        {
                            logger.LogWarning(cleanupError, "MQTT disconnect failed; stopping worker.");
                            throw;
                        }
                    }
                }

                await Task.Delay(TimeSpan.FromSeconds(3), stoppingToken);
            }
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
        {
            // 正常停止后台服务。
        }
        finally
        {
            if (client.IsConnected)
            {
                try
                {
                    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                    await client.DisconnectAsync(
                        factory.CreateClientDisconnectOptionsBuilder().Build(), timeout.Token);
                }
                catch (Exception ex)
                {
                    logger.LogWarning(ex, "MQTT graceful disconnect failed.");
                }
            }
        }
    }
}
```

运行 `dotnet run`，使用 MQTTX 发布遥测。停止本地 Broker 后再启动，可以观察 Worker 的连接恢复日志。使用 Ctrl+C 结束 Worker。

生产级实现应进一步区分永久性认证/权限错误与暂时网络错误，并采用指数退避、随机抖动、健康检查、配置注入、稳定且不冲突的 Client ID 等机制。示例中的固定三秒检查与日志回调只是教学实现，不是完整的可靠消费系统。

### 消息处理与数据持久化

当 MQTT 消息进入后端，通常需要经过解析、校验、去重、业务处理和数据库持久化。不要在回调中无控制地启动大量异步任务；可以使用有界 `Channel<T>` 或其他队列机制进行背压与受控并发。

如果采用默认协议自动确认，业务尚未持久化就确认消息的风险取决于处理设计；仅将数据放入内存队列并返回，并不等于已可靠落库。重要消息应设计可恢复的持久化流程，必要时结合 MQTTnet 的手动确认能力，在满足相应条件后确认，并设计失败重试与隔离机制。不要假设返回错误原因码就会自动重投递业务数据。

例如将 `messageId` 作为稳定业务标识，在 PostgreSQL 普通表中建立唯一约束，并使用 `INSERT ... ON CONFLICT DO NOTHING` 保证重复事件不会重复入库。若使用 TimescaleDB hypertable，唯一索引还必须满足其分区列约束；可以使用独立的去重表，或根据数据模型设计复合键。消息 ID 必须在同一业务事件重试时保持不变。

## 安全与故障排查

### 安全边界

正式工业环境应配置 TLS、证书验证、客户端认证、最小权限 Topic ACL、网络隔离和审计日志。禁止匿名生产连接，避免在源码或日志中记录密码，不能通过关闭证书验证解决 TLS 配置问题。

设备与后端应根据自身职责获取不同的发布和订阅权限。例如普通遥测生产者不应拥有全站点的业务指令发布权限。未经授权，不应在真实工业 Broker 上测试通配符订阅或发送模拟消息。

### 常见问题

| 现象 | 优先排查 |
| --- | --- |
| 无法连接 | Broker 是否运行、IP、端口、网络及防火墙 |
| TCP 通但 MQTT 失败 | 协议版本、认证、TLS 设置、CONNACK 原因码 |
| 能连接但无法订阅 | Topic ACL、过滤器语法、SUBACK 结果 |
| 发布成功但收不到 | Topic 是否匹配、订阅是否已建立、发布结果、会话状态 |
| 客户端反复断线 | Client ID 是否重复、Keep Alive、网络稳定性 |
| 接收的数据重复 | QoS 1 重传、业务重试、重叠订阅以及去重机制 |
| 启动后收到旧数据 | Retain、持久会话积压、时间戳和消息有效期 |
| MQTTX 正常而 C# 异常 | 对照 Host、Client ID、协议、TLS、Topic 与 MQTTnet 版本 |
| Docker 内访问失败 | 容器的 localhost 不是宿主机；使用正确的容器网络地址 |

在 Windows 本地可以使用：

```powershell
docker logs mqtt-lab-broker
Test-NetConnection 127.0.0.1 -Port 1883
```

端口连通只能证明 TCP 层面可达，不能证明 MQTT 鉴权、订阅或者业务处理成功。使用 MQTTX 模拟消息，可以将 Broker 问题与业务代码问题分开定位。

## 总结

MQTT 的核心价值不是简单地发送 JSON，而是通过 Broker 和发布订阅模型建立解耦的消息通信架构，并通过 QoS、Retain、LWT 和 Session 等机制适应物联网中的可靠性与连接管理需求。

在工业系统中，MQTT 连接了边缘采集程序、设备监控、生产调度和数据服务，但不替代 PLC 的实时安全控制，也不承担数据库的职责。MQTTX 则为开发者提供独立于真实机械设备的通信测试手段。

掌握 MQTTnet 的连接、发布、订阅和消息回调 API 后，可以将这些能力集成到 .NET 10 的后台服务中。真正的工程实践还需要从协议确认进一步延伸到业务幂等性、持久化、重连、权限和可观测性。

## 参考资料

- [OASIS MQTT 5.0 正式标准](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html)
- [MQTT 官方网站](https://mqtt.org/)
- [Eclipse Mosquitto 配置文档](https://mosquitto.org/man/mosquitto-conf-5.html)
- [Mosquitto Docker 使用说明](https://github.com/eclipse-mosquitto/mosquitto/blob/master/docker/generic/README.md)
- [MQTTX 官方文档](https://mqttx.app/docs)
- [MQTTnet NuGet 5.2.0.1603](https://www.nuget.org/packages/MQTTnet/5.2.0.1603)
- [MQTTnet 官方代码与示例](https://github.com/dotnet/MQTTnet/tree/master/Samples/Client)
- [TimescaleDB hypertable 唯一索引约束](https://docs.timescale.com/use-timescale/latest/hypertables/hypertables-and-unique-indexes/)

> 示例环境：.NET 10、MQTTnet 5.2.0.1603、MQTT 5.0、Mosquitto 2.x。代码依据公开 API 编写，未在实际 .NET SDK 和 Broker 环境中执行编译或联调；所有设备与主题均为虚拟学习示例。
