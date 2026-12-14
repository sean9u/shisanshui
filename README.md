# 十三水（武汉打法）

一个开箱即玩的十三水：**单机版**双击就能跟三个 AI 打；**联机版**四个人各自的手机浏览器开一局，房主建房、发房号，谁都能进。不用装 App，微信里点开链接也能玩。

发牌、验牌、算水全部走同一份规则内核：单机版把它内联进 HTML，联机版由服务端加载，保证两边判罚完全一致。

## 目录结构

```
shisanshui/
├── offline/
│   └── index.html          单机版（单文件，双击即玩，无外部依赖）
├── public/
│   ├── index.html          联机版前端页面
│   └── app.js              联机版前端逻辑
├── server.js               联机版服务端（HTTP 静态 + WebSocket + 房间 + 补 AI + 断线重连）
├── engine.js               规则内核（服务端 require，前端 /engine.js 也能直接用）
├── package.json
├── render.yaml             Render 免费部署配置
├── docs/
│   ├── rules.md            规则细则（本桌自己拍板的几个点写在这）
│   └── screenshots/        界面截图
└── .gitignore
```

## 一、单机版

直接双击 `offline/index.html`，或拖进浏览器。你 vs 西家 / 北家 / 东家三个 AI。

- 点手牌选中 → 点上方的牌墩放入；点已摆好的牌可以取回
- 「自动摆牌」穷举 13 张的所有分法求最优；「比牌」结算
- 顶栏「设置」里可改摆牌时限（0 = 不限时），「战绩」看历史，结算面板里点「AI 分析」复盘
- 累计总水、时限都存在本机 localStorage

## 二、联机版

```bash
npm install
npm start          # 打开 http://localhost:8080
```

同一个 WiFi 的手机直接用终端打印的局域网地址就能进。

## 功能

- 四人手机浏览器开局，房主建房、发房号，链接一点自动填好房号
- 发牌 / 验牌 / 摆牌合法性 / 比牌 / 算水全在服务端，客户端改不了牌
- 空位自动补 AI，一个人也能开局；摆牌时限可选（不限时 / 30～120 秒），超时按最优摆法自动交
- 断线自动重连回原座位；掉线没交牌的，服务端自动帮摆后正常结算
- **「AI 分析」**（两种版本都有）：结算后点一下，穷举你这 13 张的所有合法摆法（约 2.2～2.4 万种），拿本局另外三家的实际牌型回算，告诉你有没有更赚的摆法、能多收（或少输）多少水，并把两种摆法的牌并排摆出来对比；手上有特殊牌型时还会对比「亮牌 vs 正常摆」哪个划算
- **「我的战绩」**（两种版本都有）：每局自动存一条（时间、第几局、你赚赔多少水、四家三道牌型、累计水），点开看明细，可清空

> 联机版填一个「同步码」（战绩面板顶部），战绩会存到云端，换手机、清浏览器数据都还在；不填就只存本机。原理见下面「云端战绩」。

## 三、0 元上云：电脑上部署一次，之后只用手机

### 1. 把代码放上 GitHub

1. github.com 登录 → 右上角 **+ → New repository**，名字随意（比如 `shisanshui`），选 **Public**，创建
2. 进去点 **Add file → Upload files**，把 `server.js`、`engine.js`、`package.json`、`render.yaml`、`.gitignore` 拖进去提交
3. 再点 **Add file → Upload files**，把 `public` 整个文件夹拖进去（会保留目录），提交
4. `offline/` 和 `docs/` 传不传都不影响部署

### 2. Render 开免费服务

1. render.com 用 GitHub 登录
2. **New → Web Service**，选刚建的仓库
3. Runtime `Node` / Build `npm install` / Start `npm start` / 实例类型 **Free** / 区域 Singapore（仓库里有 `render.yaml` 会自动读）
4. 等 2～3 分钟，拿到 `https://xxxx.onrender.com`

HTTPS 和 WebSocket 都是通的，微信里直接点开就能玩，不需要小程序。

### 3. 别让它睡过去

Render 免费版 15 分钟没人访问就休眠，下次打开要等 40～60 秒。仓库里已经带了 `.github/workflows/keepalive.yml`，每 10 分钟自动请求一次 `/health`（用的是 GitHub Actions 免费额度，不用注册第三方），推上去就自动跑，也可以在仓库 Actions 页面点 `Run workflow` 手动跑一次。

### 4. 云端战绩（可选，开了才同步）

Render 免费实例的硬盘是临时的，写进文件重启就没了，所以战绩改存到自己的 GitHub 仓库：服务端拿到一个有写权限的令牌，把每个同步码的战绩写进仓库的 `data` 分支（`hist/<同步码>.json`）。

1. GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens** → **Generate new token**
2. Repository access 选 **Only select repositories** → 勾 `shisanshui`；权限只给 **Contents: Read and write**（Metadata 会自动带上只读）
3. Render → 你的服务 → **Environment** → 加三条环境变量：
   - `GH_DATA_TOKEN` = 刚才那个令牌
   - `GH_DATA_REPO` = `sean9u/shisanshui`
   - `GH_DATA_BRANCH` = `data`（不填默认就是 data）
4. 保存后会自动重新部署。没配这几条时，接口返回「云端同步未开启」，前端自动退回只存本机，不影响玩

游戏里：**我的战绩** → 顶部填一个同步码（4-24 位，自己定，比如 `wuhan-8848`）→ 点「同步」。以后换手机填同一个同步码就能看到之前的记录；朋友之间填各自的，不要共用。

### 5. 怎么玩

1. 打开网址 → 填昵称 → **创建房间 · 当房主** → 拿到 4 位房号
2. **复制链接**发微信群，朋友点开房号自动填好
3. 你点 **开始这一局**（人不够时空位自动补 AI）
4. 摆牌：点手牌 → 点牌墩放入 → **摆好了**；四家交完自动结算，你点 **下一局**
5. 结算面板里可以点 **AI 分析** 复盘、点 **我的战绩** 看历史

## 四、手机自己当服务器（安卓 Termux）

> 房主 ≠ 服务器。上面那种方式里房主只是第一个进房的人，关掉手机别人照样能打完这局。下面这条才是把手机真的当服务器。

```bash
pkg update && pkg upgrade -y
pkg install nodejs -y
cd ~/shisanshui && node server.js
```

- 同一个 WiFi：手机浏览器访问 `http://手机IP:8080`
- 异地：`pkg install openssh -y` 后 `ssh -R 80:localhost:8080 nokey@localhost.run`，它给的 `https://xxx.lhr.life` 发给朋友（地址每次重启都变）
- 坑：锁屏容易被系统杀、发热耗电、网断房间就没了

## 五、规则

详见 [`docs/rules.md`](docs/rules.md)。一句话版本：

- 52 张，每人 13 张，头道 3 / 中道 5 / 尾道 5，必须 **头道 < 中道 ≤ 尾道**，否则倒水，每家赔 6 水
- 同花顺 > 铁支 > 葫芦 > 同花 > 顺子 > 三条 > 两对 > 对子 > 乌龙；头道只认 三条 > 对子 > 乌龙；A 最大，A2345 是最小顺子；同牌型同点数平局，不比花色
- 加注：头道三条 3；中道葫芦 2、铁支 8、同花顺 10；尾道铁支 4、同花顺 5
- 特殊牌型只开 5 种：清龙 52 / 一条龙 26 / 六对半 4 / 三顺子 4 / 三同花 3，亮牌按人头收
- 不设庄家，四家互比；打枪 ×2，全垒打再 ×2（单家最多 ×4）

## 六、已知限制

- Render 免费实例会休眠，不爽就挂个保活
- 房间状态存内存，服务重启（重新部署 / 休眠回收）房间就没了，重开一局即可
- 微信内置浏览器能玩，但微信里不能用 IP+端口访问（`http://192.168.x.x:8080` 打不开），局域网玩法请用手机自带浏览器
- 没做账号体系、金币、观战、聊天、房号防刷
- 单机版的战绩只存本机（单文件版没有服务端，云端同步只在联机版里）