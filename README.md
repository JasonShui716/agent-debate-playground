# Agent Debate Playground

一个可本地部署的多 Agent 辩论系统，支持多模型混合、会话恢复、运行中暂停/恢复、人类插话和只读分享页。

## 功能概览

- 多 Agent 同台辩论（同一 provider 可重复添加）
- 支持 provider：`openai` / `anthropic` / `gemini` / `host_proxy`（OpenAI-compatible）
- 每个 Agent 独立配置：
  - 角色名、模型、System Prompt
  - Temperature、Max Tokens
  - Reasoning 参数（OpenAI `reasoning_effort` / Anthropic thinking budget）
  - 原生联网搜索开关（可选）
- 运行控制：开始、打断（暂停）、恢复、手动总结
- 会话管理：历史 run 列表、重新附着、删除/强制删除
- 人类插话：暂停状态下插入人工观点并继续
- 分享页：生成只读分享链接并支持截图导出

## 原生联网搜索（按 Agent）

项目使用各模型的**原生搜索能力**，不是外部爬虫/外挂检索：

- OpenAI：使用 Responses API + web search tool
- Anthropic：使用 Messages API + `web_search_20250305` tool
- Gemini：使用 GenerateContent + `google_search` tool

说明：

- 是否可用取决于你的账号权限、模型能力和网关兼容性。
- `host_proxy` 走 OpenAI-compatible 接口，不保证支持原生搜索工具。
- UI 里的“搜索结果条数 / 搜索角度补充”会作为原生搜索参数或提示信息传入。

## 快速启动（开发）

```bash
npm i
npm run dev
```

访问：`http://localhost:3000`

## Docker 部署

```bash
docker compose up -d --build
```

默认访问：`http://localhost:3020`

可通过环境变量改宿主机端口：

```bash
AGENT_DEBATE_HOST_PORT=4020 docker compose up -d --build
```

## 配置方式

### 1) 页面内配置（推荐）

在「设置」中保存各 provider 的 Base URL / API Key 到服务端会话。

特点：

- API Key 保存在服务端会话数据中（不会回显）
- 前端本地只保存非敏感配置（topic、agents 参数等）

### 2) 环境变量（可选）

可在容器或进程环境中提供默认 Key：

- `OPENAI_API_KEY`
- `ANTHROPIC_API_KEY`
- `GEMINI_API_KEY`（或 `GOOGLE_API_KEY`）

## Host Proxy

`host_proxy` 预期你的服务提供 OpenAI 兼容接口，例如：

- `POST /v1/chat/completions`

在 UI 中填写该代理的 `baseUrl`（例如 `http://localhost:8000`）。

## 反向代理（可选）

- Nginx 示例：`deploy/nginx-agent-debate.conf`
- systemd 示例：`deploy/agent-debate.service`

SSE 相关接口已考虑关闭 buffering（避免流式更新卡住）。

## 数据与会话

- 数据目录：默认 `./data`（容器内 `/app/data`）
- 每个 run 持久化：`meta.json` + `transcript.json`
- 服务重启后可继续附着历史会话；活动 run 支持恢复

## 常见问题

### 1) 管理员可以看见但无法控制某些 run？

通常是 run 状态与内存执行态不一致。当前版本已支持从持久化元数据恢复活动 run 控制态。

### 2) 打断后没有“立刻”停止？

暂停在 turn 边界生效；如果当前模型请求还在生成，可能会等该轮完成后进入 paused。

### 3) Gemini 某些模型 404？

模型可见性受 API 版本和账号权限影响；可先在「模型列表」中拉取后选择可用模型。

## 开发命令

```bash
npm run lint
npm run build
```

