# 神农AI 云托管 tcb 速查

## 环境信息

| 项目 | 值 |
| --- | --- |
| 服务名 | `shennong-ai` |
| 环境 ID | `cloud1-4giky3q4b410bdbd` |
| 地域 | `ap-shanghai` |
| 访问地址 | https://shennong-ai-340616-13-1370635241.sh.run.tcloudbase.com |
| 规格 | 1 核 2G |
| 实例数 | `MinNum=0`（空闲缩容）/ `MaxNum=1` |
| 持久化 | CFS 挂载到 `/mnt/cfs`，`data`、`uploads` 为软链接 |

> 注意：`tcb cloudrun detail` 会**明文输出环境变量**，不要把输出或截图发出去。

---

## 0. 登录与切换环境

```bash
tcb login
tcb env list
tcb env use cloud1-4giky3q4b410bdbd
```

---

## 1. 查看服务

```bash
# 服务列表
tcb cloudrun list

# 服务详情（含环境变量，注意保密）
tcb cloudrun detail -s shennong-ai
```

只看关键配置（不打印密钥）：

```powershell
$d = (tcb cloudrun detail -s shennong-ai --json | Out-String | ConvertFrom-Json).data
[pscustomobject]@{
  Version = $d.OnlineVersionInfos[0].VersionName
  Image   = $d.OnlineVersionInfos[0].ImageUrl
  MinNum  = $d.ServerConfig.MinNum
  MaxNum  = $d.ServerConfig.MaxNum
  Cpu     = $d.ServerConfig.Cpu
  Mem     = $d.ServerConfig.Mem
}
```

---

## 2. 调整实例数（秒开 / 省钱）

先取当前镜像地址：

```powershell
$img = (tcb cloudrun detail -s shennong-ai --json | Out-String | ConvertFrom-Json).data.OnlineVersionInfos[0].ImageUrl
```

### 常驻 1 个实例（随时秒开）

```powershell
tcb cloudrun deploy -s shennong-ai --image-url $img --port 3001 --min-num 1 --max-num 1 --force --wait
```

### 改回按需（空闲缩到 0）

```powershell
tcb cloudrun deploy -s shennong-ai --image-url $img --port 3001 --min-num 0 --max-num 1 --force --wait
```

说明：

- `--image-url` 只更新配置，约 1–2 分钟，**不会重新构建镜像**
- 用 `--source` 会触发完整构建，约 5–8 分钟
- `--max-num` 必须 ≥ `--min-num`
- `MaxNum` 请保持 1（SQLite + CFS 不支持多实例并发写）
- 执行时会问 `Enable gray deployment?`，直接回车选 **No**
- 每次修改会重启一次服务，有几十秒短暂中断

---

## 3. 发布新代码（完整构建）

```powershell
tcb cloudrun deploy -s shennong-ai --source "D:\K5\Herb-v1.3-prod" --port 3001 --open-access-types PUBLIC --force --wait
```

- 会重新安装依赖并构建镜像
- 不传 `--env-params` 会保留现有环境变量
- 同样会问灰度发布，选 No

---

## 4. 只重启，不换代码

用当前镜像再部署一次即可：

```powershell
$img = (tcb cloudrun detail -s shennong-ai --json | Out-String | ConvertFrom-Json).data.OnlineVersionInfos[0].ImageUrl
tcb cloudrun deploy -s shennong-ai --image-url $img --port 3001 --force --wait
```

---

## 5. 查看日志

```bash
# 部署记录（会提示输入服务名：shennong-ai）
tcb cloudrun record list

# 运行日志
tcb cloudrun logs process --run-id <runId>

# 构建日志
tcb cloudrun logs build --build-id <buildId>
```

`record list` 里的 `RunId` 和 `BuildId` 就是上面要填的值。

---

## 6. 健康检查

```powershell
$u = "https://shennong-ai-340616-13-1370635241.sh.run.tcloudbase.com"
curl.exe -s -o NUL -w "health=%{http_code}`n" "$u/health"
curl.exe -s "$u/api/herbs?page=1&limit=1"
```

---

## 7. 回滚版本

```powershell
# 先看部署记录，拿到旧版本名，如 shennong-ai-025
tcb cloudrun record list

tcb cloudrun version rollback -s shennong-ai --rollback-version-name shennong-ai-025 --force
```

---

## 8. 修改环境变量

推荐在控制台改：云托管 → 服务配置 → 环境变量。

如果一定要用 CLI，注意 `--env-params` 是**整体覆盖**，必须把所有变量一起传，否则会被清空：

```powershell
tcb cloudrun deploy -s shennong-ai --image-url $img --port 3001 --env-params '{"KEY1":"value1","KEY2":"value2"}' --force --wait
```

不要把真实密钥写进脚本或聊天记录。

---

## 9. 常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 首次打开慢 30–60 秒 | `MinNum=0` 冷启动 | 改 `MinNum=1`，或控制台配定时伸缩 |
| 部署失败 | 构建/推送失败 | 看 `logs build --build-id` |
| 容器起不来 | 启动报错（EACCES/ENOENT/端口） | 看 `logs process --run-id` |
| 503 / 502 | 实例未就绪或重启中 | 等 30 秒重试，持续则看日志 |
| 数据没更新 | CFS 未挂载或写入失败 | 检查 `/mnt/cfs` 挂载与目录权限 |
| 页面登录态异常 | 前端脚本加载失败 | 检查 `/js/vendor/*` 是否 200 |

---

## 10. 费用相关

- `MinNum=0`：不访问时不产生实例费用
- `MinNum=1`：1 核 2G 常驻，约几十元/月，具体以账单为准
- 定时伸缩：只在指定时段常驻，成本介于两者之间