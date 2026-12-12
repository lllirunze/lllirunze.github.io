---
title: TimescaleDB 时序数据库原理与工业物联网实践
published: 2026-12-12
description: '以工业设备遥测为例，使用 Hypertable、时间桶、连续聚合和保留策略构建可查询的时序数据链路。'
image: '../../assets/images/posts/timescaledb/timescaledb-cover.webp'
tags: ['timescaledb', 'sql', 'iot', 'dotnet']
category: 'Development'
draft: false
lang: 'zh-CN'
---

一台堆取料机每秒都可能上报温度、电流、速度和振动。监控页面需要最新值，趋势图需要最近几小时的曲线，报表又需要几个月的统计。当设备数量和采样频率持续增长，数据能否写入只是起点；如何按时间高效查询、压缩历史数据并安全清理，才是长期运行的难题。

上一篇[《MQTT 协议原理与工业物联网中的 .NET 实践》](/posts/dotnet-mqtt/)讨论了设备数据如何送达应用。本文接着讨论数据到达之后的存储和查询。示例面向熟悉 SQL 和 PostgreSQL 的读者，采用 PostgreSQL 16、TimescaleDB 2.x 的接口思路；版本敏感的功能需以实际安装版本为准。

## TimescaleDB 为 PostgreSQL 增加了什么

TimescaleDB 是 PostgreSQL 扩展。应用仍通过 PostgreSQL 协议连接，继续使用 SQL、事务和 Npgsql 等客户端。设备档案、工单等关系型数据仍可放在普通表；持续增长的遥测记录适合放入 Hypertable（超级表）。

假设 100 台设备每秒各写入一条记录，一天就有 864 万行，30 天约 2.59 亿行。这只是行数估算，磁盘占用还取决于行宽、索引、WAL 和历史数据的压缩效果。时序数据通常按时间范围读取，近期数据访问频繁，旧数据更多用于统计，也会遇到补传和重复消息。

Hypertable 在 SQL 中表现为一张表，底层按时间范围拆成多个 Chunk。查询带上时间范围时，数据库可以排除无关 Chunk，再使用相关 Chunk 内的索引。Chunk 通常在相应时间范围首次写入时创建。

![Hypertable 按采样时间拆分为多个 Chunk，查询最近一小时只访问相关 Chunk](../../assets/images/posts/timescaledb/timescaledb-transparent-scalability.webp)

## 用一张遥测表完成最小实验

建议在独立实验数据库中执行以下 SQL。先确认目标数据库已启用扩展；扩展需要在每个使用它的数据库中分别启用。

```sql
CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE device (
    device_id text PRIMARY KEY,
    device_name text NOT NULL
);

INSERT INTO device VALUES
    ('SR-001', '堆取料机 1'),
    ('SL-001', '装船机 1');

CREATE TABLE telemetry (
    measured_at timestamptz NOT NULL,
    device_id text NOT NULL REFERENCES device(device_id),
    temperature double precision,
    current_a double precision,
    speed_mps double precision,
    quality smallint NOT NULL DEFAULT 0,
    received_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (device_id, measured_at)
);

SELECT create_hypertable(
    'telemetry',
    by_range('measured_at', INTERVAL '1 day'),
    if_not_exists => true
);
```

`measured_at` 是设备采样时间，`received_at` 是入库时间。设备补传时，这两个时间可能相差很久。本文约定 `quality = 0` 表示有效采样；具体质量码应以设备协议为准。缺失测量值使用 `NULL`，不要写成零。

这里的主键同时包含设备和采样时间，既用于识别重复采样，也满足 Hypertable 的要求：唯一索引必须包含所有分区维度。如果同一设备在同一时间精度内可能有多条记录，还要把通道或采样序号纳入键。

下面生成两台设备过去 48 小时、每分钟一条的合成数据，共 5760 条。`ON CONFLICT DO NOTHING` 让重复运行不产生重复记录，但它只适用于“同一键的采样不可变”的约定。

```sql
INSERT INTO telemetry (
    measured_at, device_id, temperature, current_a, speed_mps
)
SELECT t, d.device_id,
       45 + random() * 10,
       12 + random() * 5,
       2 + random() * 0.5
FROM generate_series(
    date_trunc('minute', now()) - INTERVAL '48 hours',
    date_trunc('minute', now()) - INTERVAL '1 minute',
    INTERVAL '1 minute'
) AS series(t)
CROSS JOIN device AS d
ON CONFLICT (device_id, measured_at) DO NOTHING;

ANALYZE telemetry;

SELECT chunk_name, range_start, range_end
FROM timescaledb_information.chunks
WHERE hypertable_name = 'telemetry'
ORDER BY range_start;
```

一天的 Chunk 间隔只是实验起点。间隔过大，活跃索引可能占用过多内存；间隔过小，又会增加 Chunk 数量和维护开销。应结合实际写入量、查询范围与机器内存调整。

## 先查原始记录，再做时间桶统计

实时页面往往只需要某台设备最近的有效采样。主键 `(device_id, measured_at)` 已支持按设备和时间倒序查找，不必一开始就建立等价索引。

```sql
SELECT measured_at, temperature, current_a, speed_mps
FROM telemetry
WHERE device_id = 'SR-001'
  AND measured_at >= now() - INTERVAL '1 hour'
  AND quality = 0
ORDER BY measured_at DESC
LIMIT 1;
```

查不到记录时，页面应显示数据缺失或设备离线，而不是把温度和电流显示为零。历史曲线使用半开区间 `>= start AND < end`，可以避免相邻窗口重复计数，也便于按时间范围排除 Chunk。

`time_bucket` 把采样时间映射到固定时间桶。下面每五分钟输出平均、最低和最高温度：

```sql
SELECT time_bucket(INTERVAL '5 minutes', measured_at) AS bucket,
       avg(temperature) AS avg_temp,
       min(temperature) AS min_temp,
       max(temperature) AS max_temp,
       count(temperature) AS sample_count
FROM telemetry
WHERE device_id = 'SR-001'
  AND measured_at >= now() - INTERVAL '6 hours'
  AND measured_at < now()
  AND quality = 0
GROUP BY bucket
ORDER BY bucket;
```

若采样频率为每秒一次，一天有 86400 个原始点，五分钟聚合后只有 288 个时间桶。保留最小值和最大值很重要：平均值可能掩盖短时温度峰值。没有采样的桶不会自动出现；需要连续横轴时可用 `time_bucket_gapfill` 补桶，但插值或沿用前值都只是估算，不能掩盖真实断连。

## 用连续聚合保存历史统计

每次打开报表都重新扫描数月原始数据，会重复计算同一段历史。Continuous Aggregate（连续聚合）把统计结果物化，再由后台策略刷新指定时间窗口。它不会在每次插入后同步更新，因此需要理解刷新延迟。

```sql
CREATE MATERIALIZED VIEW telemetry_5m
WITH (timescaledb.continuous) AS
SELECT time_bucket(INTERVAL '5 minutes', measured_at) AS bucket,
       device_id,
       count(*) AS sample_count,
       count(temperature) AS temp_count,
       sum(temperature) AS temp_sum,
       avg(temperature) AS avg_temp,
       min(temperature) AS min_temp,
       max(temperature) AS max_temp
FROM telemetry
WHERE quality = 0
GROUP BY bucket, device_id
WITH NO DATA;

CALL refresh_continuous_aggregate(
    'telemetry_5m',
    time_bucket(INTERVAL '5 minutes', now() - INTERVAL '49 hours'),
    time_bucket(INTERVAL '5 minutes', now())
);

SELECT add_continuous_aggregate_policy(
    'telemetry_5m',
    start_offset => INTERVAL '7 days',
    end_offset => INTERVAL '5 minutes',
    schedule_interval => INTERVAL '5 minutes'
);
```

`WITH NO DATA` 先创建视图，随后显式刷新。示例策略每五分钟运行，回看最近七天，但暂不物化最靠近现在的五分钟。超过七天的补传数据不会由这个策略自动重新计算，需要在补传流程中定向刷新。若要用五分钟统计计算小时平均值，应使用 `sum(temp_sum) / sum(temp_count)`，不能直接平均各桶的 `avg_temp`，因为每桶有效样本数可能不同。

## 历史数据如何压缩与过期

近期 Chunk 以写入和短时间查询为主；较旧的 Chunk 可考虑 Hypercore 列存，按设备和时间组织批次，供历史分析使用。下面的列存策略采用 TimescaleDB 2.18 及以后版本的接口，执行前应核对本地发行版和扩展版本。

```sql
ALTER TABLE telemetry SET (
    timescaledb.enable_columnstore = true,
    timescaledb.segmentby = 'device_id',
    timescaledb.orderby = 'measured_at DESC'
);

CALL add_columnstore_policy(
    'telemetry',
    after => INTERVAL '7 days',
    if_not_exists => true
);
```

策略以 Chunk 的时间范围判断转换条件。前面只生成了 48 小时的样本，因此不会立刻看到七天后的转换效果。转换也会消耗 CPU 和 I/O，应根据补传延迟及历史修改频率选择时间点。

原始数据通常不能无限保存。下面以原始采样保留 90 天、五分钟统计保留 365 天说明策略关系；这些期限只是实验参数，不能代替业务或合规要求。

```sql
-- 以下策略会自动删除过期数据，仅在实验库或确认方案后执行
SELECT add_retention_policy(
    'telemetry', drop_after => INTERVAL '90 days',
    if_not_exists => true
);

SELECT add_retention_policy(
    'telemetry_5m', drop_after => INTERVAL '365 days',
    if_not_exists => true
);
```

删除按 Chunk 进行，不保证刚满 90 天的单条记录立即消失。连续聚合刷新窗口也要短于原始数据的保留期限；若重新刷新已清理的历史区间，长期统计可能随之消失。正式运行前应监控后台任务、确认备份和恢复流程。

## 接入 .NET 采集服务时的边界

TimescaleDB 仍使用 PostgreSQL 协议，.NET 应用可以继续使用 Npgsql。单条或小批量写入可用参数化 `INSERT`；吞吐较高时再评估批量写入或 Binary COPY。COPY 本身没有 `ON CONFLICT`，需要幂等处理时可先写入暂存表，再合并到 Hypertable。

设备、MQTT 与数据库之间也没有天然的端到端事务。Worker 应设置有界缓冲、重试上限与持久化交接机制；设备时间要按明确时区转换为 UTC，不能把本地时间直接标记为 UTC。`NpgsqlDataSource` 应在应用生命周期内复用，避免每条消息都创建新的连接池。

建模时还要区分指标类型：温度是瞬时值，可看最小、最大和平均；累计电量是计数器，需处理归零和回绕，不能直接求和；运行或故障状态应按持续时间与状态变化分析，不能简单把记录条数乘以固定采样间隔。

## 小结

工业遥测链路可以按“原始采样写入 Hypertable → 时间范围查询与时间桶聚合 → 连续聚合保存历史统计 → 旧 Chunk 列存 → 按策略清理”逐步建立。先用真实设备数量、采样频率和页面查询验证 Chunk 间隔及索引，再确定压缩与保留期限。TimescaleDB 减少了手工维护时间分区和聚合任务的工作，但设备时钟、重复消息、补传、数据质量和备份仍要由系统设计解决。

## 参考资料

- [Tiger Data：创建 Hypertable](https://www.tigerdata.com/docs/reference/timescaledb/hypertables/create_hypertable)
- [Tiger Data：创建连续聚合](https://www.tigerdata.com/docs/build/continuous-aggregates/create-a-continuous-aggregate)
- [Tiger Data：Hypercore 配置](https://www.tigerdata.com/docs/build/columnar-storage/setup-hypercore)
- [Tiger Data：数据保留策略](https://www.tigerdata.com/docs/reference/timescaledb/data-retention/add_retention_policy)
- [Npgsql 官方文档](https://www.npgsql.org/doc/)

> 本文 SQL 根据提供的知识文档整理，尚未在连接到 TimescaleDB 的环境中逐条执行。应用前请核对实际扩展版本，并先在独立实验数据库验证。
