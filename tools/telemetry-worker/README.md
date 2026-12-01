# 匿名使用统计接收端

这是 `https://stats.kibicloud.top/v1/ping` 的 Cloudflare Worker + D1 实现。
应用每台机器每天最多请求一次,只发送三个字段:

```json
{ "iid": "随机 UUIDv4", "v": "2.0.0", "os": "win10 | win11 | other" }
```

Worker 不读取 IP、User-Agent,不写请求日志;同一个 `iid + day` 只落一条。

---

## 0. 前置条件

- `kibicloud.top` 已托管到 Cloudflare(域名服务器已改成 Cloudflare 分配的两个 NS,
  控制台显示 **Active**)。
- 本机有 Node.js 18+。下面的命令都在 `tools/telemetry-worker/` 目录执行。
- 第一次使用 Wrangler 需要登录:

```powershell
cd tools/telemetry-worker
npx wrangler login
```

> 如果域名不在 Cloudflare,`custom_domain` 路由无法创建。要么把 DNS 迁到
> Cloudflare,要么改用一台有公网 IP 的服务器反向代理。不要用 `*.workers.dev`
> 作为正式地址:它在中国大陆通常不可达,会让统计严重偏向能翻墙的用户。

---

## 1. 创建 D1 数据库

```powershell
npx wrangler d1 create uta-learn-next-stats
```

命令会输出一段 `database_id = "..."`。把它填进 `wrangler.toml` 的
`[[d1_databases]]` 段,替换掉 `<create with: ...>` 占位符:

```toml
[[d1_databases]]
binding = "DB"
database_name = "uta-learn-next-stats"
database_id = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

---

## 2. 建表

先建本地库(可选,用于 `wrangler dev` 调试),再建线上库:

```powershell
npx wrangler d1 execute uta-learn-next-stats --local  --file schema.sql
npx wrangler d1 execute uta-learn-next-stats --remote --file schema.sql
```

表结构只有四列:

```sql
pings(iid TEXT, day TEXT, v TEXT, os TEXT, PRIMARY KEY (iid, day))
```

---

## 3. 部署 Worker 和自定义域名

```powershell
npx wrangler deploy
```

`wrangler.toml` 里的路由必须是**纯主机名**,不能带 `/v1/ping`:

```toml
routes = [
  { pattern = "stats.kibicloud.top", custom_domain = true }
]
```

路径由 Worker 自己判断。部署成功后 Cloudflare 会自动为
`stats.kibicloud.top` 创建 DNS 记录和证书。如果这个子域原来有 A/CNAME
记录,先在 DNS 面板删掉,避免冲突。

---

## 4. 验证

### 正常请求

PowerShell:

```powershell
$body = '{"iid":"4f1c2a9e-7b3d-4e2a-9c61-0d8e5b7a3f10","v":"2.0.0","os":"win11"}'
curl.exe -i -X POST https://stats.kibicloud.top/v1/ping `
  -H "Content-Type: application/json" -d $body
```

期望返回 `HTTP/2 204`。再发一次同样的请求也应是 204,但数据库里不会多一行。

### 错误请求

```powershell
curl.exe -i -X POST https://stats.kibicloud.top/v1/ping `
  -H "Content-Type: application/json" -d '{"iid":"bad","v":"2.0.0","os":"win11"}'
```

期望返回 `400` 和 `{"error":"bad iid"}`。

### 看数据

```powershell
npx wrangler d1 execute uta-learn-next-stats --remote `
  --command "SELECT day, COUNT(DISTINCT iid) AS dau FROM pings GROUP BY day ORDER BY day DESC LIMIT 30;"
```

`queries.sql` 里还有周活、月活、新增安装、版本分布、系统分布的现成 SQL。

---

## 5. 应用侧配置

默认地址已经是 `https://stats.kibicloud.top/v1/ping`
(`backend/app/telemetry.py`)。不需要改代码。

本地调试时不想发心跳,设置环境变量:

```powershell
$env:UTALEARN_TELEMETRY = "0"
```

如果要临时换地址,不改代码:

```powershell
$env:UTALEARN_TELEMETRY_URL = "https://your-endpoint.example/v1/ping"
```

应用在启动 60 秒后发一次;失败静默放弃,不重试、不排队。

---

## 6. 安全与运维

- **不要打开请求日志**:`wrangler.toml` 已设置 `observability.enabled = false`。
- **不要给这个接口加 CORS**:它只给 Python 客户端用,不需要浏览器跨域。
- **Bot Fight Mode / 安全级别**:如果开启了会挑战非浏览器请求的规则,给
  `stats.kibicloud.top/v1/ping` 加一条 WAF 跳过规则,否则客户端会静默失败。
- **限流(可选)**:在 Cloudflare 控制台给 `/v1/ping` 加一条速率限制
  (例如每 IP 每分钟 60 次)。Worker 本身仍然不读取 IP。
- **免费额度**:每台机器每天 1 次请求,Worker 免费额度和 D1 免费额度都远远够用。

### 数据保留

Worker 每天 04:00 UTC(北京时间 12:00)自动执行一次:

```toml
[triggers]
crons = ["0 4 * * *"]
```

处理逻辑是先把 400 天前的原始心跳按天汇总到 `daily(day, installs)`,
再删除这些原始行。两条语句都按 `day` 幂等,中途失败后下一次会补上。

历史日活用 `queries.sql` 里的“历史日活”查询,会把 `daily` 和最近
400 天的原始表合并。版本分布和系统分布只对最近 400 天有效,因为汇总表
只保留每天的活跃安装数。

---

## 7. 常见错误

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 部署报 `Paths are not allowed in Custom Domains` | 路由带了 `/v1/ping` | 改成纯主机名 `stats.kibicloud.top` |
| 访问返回 1016 / DNS 不解析 | 域名没接入 Cloudflare 或子域有旧记录 | 检查 NS 状态,删除冲突的 A/CNAME |
| 访问返回 522 / 523 | 自定义域名没绑定成功 | 重新 `wrangler deploy`,检查 Workers → Custom Domains |
| 返回 500 / D1 错误 | `database_id` 没填或没建表 | 重做第 1、2 步 |
| 应用端一直没数据 | 代理拦截、WAF 挑战、或当天已发送 | 用 curl 直连验证;检查 `telemetry_last_day` |

