# GenPsd · 图片一键拆层 Demo

基于 [GenPsd Open API](https://open.genpsd.com/docs) 的演示：上传 PNG / JPG / WebP，自动拆成透明图层，叠放预览，并下载 ZIP。

前端为纯静态页面；后端是轻量 **PHP BFF**，把浏览器里的 API Key 转发到 GenPsd，本机不落盘密钥。

---

## 功能

- 拖拽 / 点击上传图片（≤ 20 MB）
- 可选目标图层数，或交给模型自动决定
- 轮询任务状态，叠层预览，单层下载 / 整包 ZIP
- 侧栏本地历史（缩略图、重新打开、悬停删除）
- 处理中可 **停止** 任务（中止本地轮询，并尽量删除云端项目）
- 浅色 / 深色主题；API Key 仅存浏览器 `localStorage`

---

## 环境要求

| 依赖 | 说明 |
|------|------|
| PHP 8+ | 需启用 `curl`、`fileinfo` 扩展 |
| 网络 | 能访问 `https://open.genpsd.com` |
| GenPsd API Key | 在 [密钥管理页](https://open.genpsd.com/api-keys) 创建，格式 `gpsd_…` |

可选：仓库若附带可执行的 `bin/php`（静态构建），`./start.sh` 会优先使用它。该二进制默认被 `.gitignore` 忽略，克隆后请自行安装系统 PHP，或自行放入 `bin/php`。

---

## 快速开始

```bash
git clone https://github.com/<YOU>/genpsd-layers-demo.git
cd genpsd-layers-demo

# 可选：复制端口配置
cp .env.example .env   # 默认 PORT=3000

chmod +x start.sh
./start.sh
```

浏览器打开：**http://127.0.0.1:3000/**

换端口：

```bash
PORT=8080 ./start.sh
```

等价手动启动：

```bash
php -S 127.0.0.1:3000 router.php
```

---

## 使用说明

1. 打开页面后点击左下角 **API Key**，粘贴 `gpsd_…` 密钥并保存（只存在本机浏览器）。
2. 拖入或选择图片，用滑杆选择图层数（「自动」则不传 `target_layers`）。
3. 点击 **开始拆层**，右侧查看进度与图层列表；完成后可 **下载 ZIP**。
4. 侧栏「我的项目」可重新打开或删除（删除会调用 GenPsd `DELETE /projects/{id}`）。
5. 处理中可点 **停止**：立刻结束本地轮询；若云端仍在跑可能返回 409，稍后再删即可。

> **注意：** GenPsd 官方建议生产环境把 Key 放在服务端。本 Demo 为方便试用把 Key 放在浏览器，**请勿将含真实 Key 的截图 / 录屏公开**；公网部署前请改为服务端保管密钥。

---

## 目录结构

```
.
├── public/           # 静态前端（HTML / CSS / JS / 资源）
│   ├── index.html
│   ├── app.js
│   ├── style.css
│   └── assets/
├── api/              # PHP 接口
│   ├── split.php     # POST   上传并创建项目
│   ├── project.php   # GET / DELETE 查询或删除项目
│   └── zip.php       # GET    下载图层 ZIP
├── lib/
│   └── bootstrap.php # 环境、鉴权头、上游请求、MIME 检测
├── router.php        # php -S 路由
├── start.sh          # 一键启动
├── .env.example      # 仅 PORT，不含密钥
└── README.md
```

### 浏览器 ↔ BFF 接口

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/split` | `multipart` 上传 `image`，可选 `target_layers` |
| `GET` | `/api/projects/{id}` | 查询项目状态 |
| `DELETE` | `/api/projects/{id}` | 删除云端项目 |
| `GET` | `/api/projects/{id}/zip` | 下载 ZIP |

请求头携带密钥（二选一）：

- `X-GenPsd-Key: gpsd_…`
- `Authorization: Bearer gpsd_…`

BFF 再以 `Authorization: Bearer …` 调用 `https://open.genpsd.com/api/v1`。

上游 API 文档：[open.genpsd.com/docs](https://open.genpsd.com/docs)

---

## 部署建议

### 本地 / 内网 Demo（推荐起步）

继续用 `./start.sh` 或 `php -S` 即可，只监听 `127.0.0.1`。

### 反向代理（Nginx 示例）

将站点根目录指到仓库根（保证 `router.php` 与 `public/`、`api/` 可达），或改成「文档根 = `public/` + 单独把 `/api` 指到 PHP」：

```nginx
server {
    listen 80;
    server_name layers.example.com;
    root /var/www/genpsd-layers/public;
    index index.html;

    location /api/ {
        # 若用 php-fpm，按你的实际路径调整
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME /var/www/genpsd-layers/router.php;
        fastcgi_param REQUEST_URI $request_uri;
        fastcgi_pass unix:/run/php/php8.2-fpm.sock;
    }

    location / {
        try_files $uri $uri/ /index.html;
    }

    client_max_body_size 25m;
}
```

> 内置 `php -S` **不适合**作为公网生产服务器。正式环境请用 Nginx / Caddy + PHP-FPM，并限制上传体积、HTTPS、访问来源。

### Docker（可选自行封装）

镜像内安装 PHP-CLI（含 curl、fileinfo），工作目录挂载本仓库，入口：

```bash
php -S 0.0.0.0:3000 router.php
```

生产仍建议前面加反向代理与 TLS。

### 环境变量

| 变量 | 默认 | 说明 |
|------|------|------|
| `PORT` | `3000` | 仅 `start.sh` 使用 |

**不要**把 `GENPSD_KEY` 写进 `.env`：当前实现会忽略该变量，密钥只应来自浏览器请求头。

---

## 安全说明（开源 / 上线前必读）

- API Key 存在用户浏览器，任何能打开该页面的人都能用自己的 Key；若误配成「共享服务端 Key」会立刻被滥用扣费。
- 上传文件经 `finfo` / `getimagesize` 校验 MIME，仅允许 PNG / JPEG / WebP。
- 项目 ID 仅允许 `[a-zA-Z0-9_-]`；静态资源路径做了 `realpath` 前缀校验。
- ZIP 经 BFF 整包读入内存再返回，超大项目注意 PHP 内存限制。
- 历史记录与缩略图在 `localStorage`，不会上传到本仓库服务器。

---

## 常见问题

**提示 KEY_MISSING / 401**  
先在页面配置合法 `gpsd_` 密钥；确认请求带上了 `X-GenPsd-Key`。

**403 / 被网关拦截**  
检查账号状态与 Key 是否有效；本机网络是否能访问 `open.genpsd.com`。

**402 积分不足**  
到 GenPsd 账户充值；失败图层官方不扣费。

**删除返回 409**  
项目仍在规划/生成中，无法立刻删除；可先点停止结束本地等待，完成后再删。

**侧栏没有缩略图**  
新上传的项目会保存压缩后的本地缩略图；更早的历史记录无法补回原图。

---

## 许可证

[MIT](./LICENSE)

本项目为 GenPsd Open API 的第三方演示，与 GenPsd 官方无隶属关系。服务条款与计费以 [GenPsd](https://open.genpsd.com) 为准。
