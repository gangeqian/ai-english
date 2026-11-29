# AI English Tutor — Stage 0

当前交付版本为 **v0.1.0**。运行版本由 `VERSION` 定义，页面页首、`/api/config` 和调试 JSON 均可查看。v0.1.0 包含首轮语音接话修复。

用于验证实时英语口语陪练。浏览器通过 WebRTC 直连百炼收发语音，FastAPI 同源提供页面、公开配置及 SDP 交换。默认使用北京业务空间和 `qwen3.8-omni-flash-realtime`。

## 本地启动

在项目目录打开 PowerShell，使用 Python 3.11 或更新版本。Node.js 仅用于运行前端测试。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env
```

编辑 `.env`，填写北京百炼的 `DASHSCOPE_API_KEY` 和 `DASHSCOPE_WORKSPACE_ID`。也可通过 `DASHSCOPE_API_HOST` 指定官方业务空间域名，只填主机名。运行服务后访问 [本机页面](http://127.0.0.1:8000)。

```powershell
.\.venv\Scripts\python.exe app.py
```

选择教师、话题和音色，再点击开始并授权麦克风。看到「等待你说话」后，先用英语问候，模型通过 VAD 自动接话。遇到浏览器自动播放限制时，手动点击页面上的音频播放按钮。每次会话最长默认 600 秒。设置仅应用于新会话。

Android 测试需要通过设备信任的 HTTPS 同源入口访问。可将 HTTPS 反向代理指向本机服务，并在服务端设置 `APP_ACCESS_TOKEN`，在网页调试面板输入相同口令。普通局域网 HTTP 地址无法使用麦克风。默认只绑定回环地址，本机没有口令时仅允许回环访问 SDP 接口。SDP 接口使用进程级 15 次/分钟限流。

例如，使用已有的可信证书及 Nginx，将证书对应域名解析到这台 PC 的可达地址，配置 `listen 443 ssl`、`ssl_certificate`、`ssl_certificate_key`，并在 `location /` 中设置 `proxy_pass http://127.0.0.1:8000;`。手机与 PC 所在网络须允许访问该地址的 443 端口，手机访问证书覆盖的域名并确认 Chrome 无证书警告。服务端保持 `HOST=127.0.0.1`，在 `.env` 设置随机访问口令后重启 FastAPI。

## 测试

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node --test tests/client.test.js
```

- [技术架构与协议说明](docs/architecture.md)
- [真机验收步骤](docs/stage0_test_plan.md)
- [交付测试报告](docs/stage0_test_report.md)

## 调试数据与计费

字幕和调试数据保留在当前网页内存。导出的 JSON 包含事件类型、时间、配置选项、指标和 Token 分项。日志省略字幕文本、教师 Prompt、完整 SDP、音频和凭据。

在 `configs/pricing.json` 为当前模型填写同一币种的每百万 Token 单价。分项用量或单价缺失时，费用保持 N/A。当前估算适用于四项线性费率，未纳入额外服务或缓存折扣，应以百炼账单为准。

## 原仓库简介

中文名：AI英语朋友
This project is a web application for communicating with AI friend using English，it suit for student and adults.
专为想学英语口语交流的朋友打造
