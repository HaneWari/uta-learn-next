# Uta Learn Next

[![Release](https://img.shields.io/github/v/release/HaneWari/uta-learn-next)](https://github.com/HaneWari/uta-learn-next/releases)
[![Downloads](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/HaneWari/uta-learn-next/badges/downloads.json)](https://github.com/HaneWari/uta-learn-next/releases)
[![Stars](https://img.shields.io/github/stars/HaneWari/uta-learn-next)](https://github.com/HaneWari/uta-learn-next/stargazers)
[![License](https://img.shields.io/github/license/HaneWari/uta-learn-next)](./LICENSE)

跟着日语歌学日语：**逐字**卡拉 OK 高亮、只标汉字的假名注音、罗马音、中文翻译，以及按真实词元
（辞书形 + 词性 + JLPT + 中文释义）和句型整理的词汇卡。可以把自己下载的音频配任意歌词源，
能一键渲染成 60fps 的 MP4，也能把喜欢的句子做成分享卡片。

**本项目不提供音频资源，请自行获取。**

本项目在 [utalearn](https://github.com/rafaelanobre/utalearn) 基础上开发而来。

---

## 界面预览

**跟唱舞台（默认样式）** —— 上方是下一句预告，中间是当前句（逐字高亮，假名注音只标在汉字上，
另有罗马音），再往下是中文翻译和当前句的词条卡 / 句型卡，底部是播放控制与进度条。

![跟唱舞台](docs/screenshots/stage.png)

**配置 · 选歌词** —— 放好音频后在这里决定歌词从哪来：搜索、自定义、导入文件三条路。

![配置](docs/screenshots/config.png)

**搜索歌词** —— 一次并行查 QQ 音乐 / 酷狗 / Lrclib。标「逐字」的源每个字都有时间戳，
标「时长匹配」的源长度和你的音频基本一致。

![搜索歌词](docs/screenshots/search.png)

**自定义歌词** —— 没有现成时间轴也能用：粘贴文本，whisper 在你本机的音频上离线对齐。
想改某个汉字的读音就写 `[汉字](よみ)`，还可以顺带生成中文翻译。

![自定义歌词](docs/screenshots/custom.png)

**卡拉OK样式** —— 仿点歌机画面：顶部左右两栏翻译，上栏唱当前句、下栏预告下一句，
整行只有一条向右推进的扫字锋面。适合之后配自定义 MV 做成字幕成片。

![卡拉OK样式](docs/screenshots/karaoke.png)

**设置** —— 与播放样式无关的项在上面；切到卡拉OK样式后，下面才出现它独有的字号、描边、位置与配色。

![设置](docs/screenshots/settings.png)

**歌词分享卡片** —— 在歌词列表里打开，六套版式、封面取色、振假名 / 罗马音 / 翻译、
进度条 / 二维码 / 生词卡都能调，导出 1080、1620、2160 px 的 PNG，全程本机处理。

![分享卡片](docs/screenshots/share.png)

---

## 快速开始

**普通用户直接下发行包，解压即用，不用安装。** 只有核心包必须下，两个扩展包按需——
而且两个扩展包都能在应用里**一键下载安装**（用到时会给出入口），无特殊情况不必手动下载。

| 压缩包                           | 体积    | 说明                                                                                                                                                    |
| -------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UtaLearnNext-<版本>.zip`        | ~235 MB | 完整应用：搜索歌词、生成、跟唱、词条卡、歌词与卡片编辑、分享卡。本机有任意 Chromium 内核浏览器（Chrome / Edge / Brave / 360 / QQ 等）就能直接导出视频。 |
| `UtaLearnNext-chromium.zip`      | ~209 MB | 可选扩展包（**版本无关**）：内置 Chromium。只有「本机没有 Chromium 内核浏览器、又要导出视频」时才需要。                                                 |
| `UtaLearnNext-custom-lyrics.zip` | ~265 MB | 可选扩展包（**版本无关**）：自定义歌词用的语音识别 + 日中翻译模型。不用自定义歌词就不用下。                                                             |

1. 解压到一个**可写**目录。
2. 双击 **`UtaLearn Next.exe`**。不写注册表、不改 PATH、不需要管理员权限。
3. 首次打开自带示例曲「花鳥風月」，直接可以跟唱；点「配置」可以换成自己的歌。

同目录的 `启动 Uta Learn Next (控制台).cmd` 是排障入口：它保留终端窗口，能看到后端日志。
程序打不开时先用它跑一次，`localdata/logs/utalearn.log` 里也有完整记录。

> **关于安全提示** —— 启动器首次运行时 Windows SmartScreen
> 可能提示「Windows 已保护你的电脑」或「未知发布者」。这是未签名程序的正常提示，
> 点「更多信息」→「仍要运行」即可。

两个扩展包都**与版本无关**：浏览器二进制和冻结的语音模型远比应用更新慢，下载一次即可在
任意版本上复用，升级应用不必重下。

数据默认写在文件夹内的 `localdata/`、`models/`、`browsers/` 与 `exports/`（便携语义，
整个文件夹可以拷走）；如果文件夹不可写，会自动回退到 `%LOCALAPPDATA%\UtaLearnNext\`。

---

## 怎么用

### 配置：把一首歌变成可跟唱的数据集

流程是三步：**先放音频 → 再决定歌词从哪来 → 生成**。

**第 1 步 · 上传音频**（mp3 / wav / m4a / flac，最大 200MB）。跟唱必须有音频。

**第 2 步 · 选择歌词来源**，三种方式：

- **搜索歌词**：同时查 QQ 音乐、酷狗、Lrclib，每个源单独显示「搜索中 / 无结果 / 失败原因」。
  QQ 音乐和酷狗给的是**逐字时间戳**（每个字都有起止时间，高亮最准），Lrclib 只有行级时间。
  结果会自动排序：既是「逐字」、长度又和你的音频差 ≤2 秒的排最前，其余按时长升序；
  和音频长度接近的会标「时长匹配」。
- **自定义歌词**：直接粘贴文本，每行一句，不需要时间轴，用 whisper 在你上传的音频上离线对齐。
  对齐用「切片转写 + 全曲假名全局对齐 + 逐字锚定」：whisper 分短窗识别出词，再把所有歌词
  假名与所有识别假名做一次全局动态规划，逐个音取回它在转写里的时间；识别缺失的音按相邻音插值，
  整行都没识别的按歌速平摊，音频只覆盖片段时自动裁掉没唱到的头尾。
  - **自定义读音**：某个汉字 / 词组要读成别的音时写 `[汉字](读音)`，例如 `[明日](あす)`、
    `[運命](さだめ)`；假名、片假名、罗马音（`[明日](asu)`）都行，方括号与圆括号用中文全角也认。
    只标注读音不会丢逐字高亮。
  - **开启中文翻译**：生成时顺带为每句产出中文翻译（本地 int8 模型，不上传）。
- **导入歌词文件**：`.qrc` / `.krc`（逐字）、增强 LRC（逐字）、普通 LRC（逐行）。

搜到的歌词和你的音频版本不一致（片头被剪、TV size、重制版多一段）时，生成前会让你告诉程序
哪一条更长、从第几分几秒开始才是歌词真正唱的地方，把长的那条裁到和短的一致。

**第 3 步 · 生成**，完成后自动跳到播放页。

### 播放：跟唱

| 操作          | 说明                        |
| ------------- | --------------------------- |
| `空格`        | 播放 / 暂停                 |
| `← →`         | 上一句 / 下一句             |
| `Shift + ← →` | 后退 / 前进 3 秒            |
| `[ ]`         | 降 / 升一档速度（0.25×–2×） |
| `R`           | 单句循环                    |
| `F`           | 跟读模式                    |
| `T`           | 显示 / 隐藏翻译             |
| `K`           | 显示 / 隐藏词条卡片         |
| `Ctrl + Z`    | 撤销最近的卡片或歌词编辑    |
| `?`           | 快捷键一览                  |
| `Esc`         | 关闭弹窗 / 退出编辑         |

- **时间偏移**：高亮总比歌声早或晚一点时，给这首歌设一个 −2～+2 秒（精确到 0.1 秒）的偏移。
  正数让高亮和切句延后，负数让它们提前；边听边看，改动立即生效，只影响这一首，导出同样生效。
- **播放区间**：`Shift + 左键拖动`进度条圈出一段，指针停在区间内会提示「右键撤销播放区间」。
- **歌词列表**：指针移到右侧就展开，当前行高亮，点一句直接跳过去；列表里也能打开分享卡片。
- **点词查词**：单击歌词里的词，弹窗给出读音、词性、释义，可一键加入**生词本**（跨歌保存）。
- **右键菜单**：新建词条卡片、隐藏 / 显示词条卡片、隐藏 / 显示中文翻译，整首歌一起生效，
  隐藏状态下导出的视频也不会出现它们。

### 两种播放样式

设置 →「播放画面」→「播放样式」可切换，两套设置各自保存，互不覆盖。

**默认样式** 是上面第一张图：下一句在上方预告，当前句逐字高亮，下面是翻译与词条卡。
超长句按词自动折行。

**卡拉OK样式** 仿点歌机画面：

- 顶部左右两栏翻译（当前句在左、下一句在右），上栏与下栏两个位置交替唱——一句唱完，下一句在它
  原来的位置开始，另一栏接着预告再下一句。
- 整行只有**一条**向右推进的扫字锋面，字与字之间连续过渡，不会一格一格跳；锋面上叠一条羽化
  高光带，已唱的字可以带同色外发光。
- 空档 ≥ 6 秒时，下一句开头会显示三个实心圆点做起唱提示，圆点按主歌词渲染，总时长固定 6 秒。
- 字幕有 0.3 秒淡入淡出；遇到 ≥ 17 秒的间奏，间奏前后的两句不会串位。
- 字号全曲固定；过长的一句按**词组**拆成前后两半，分别放在上下两栏同时显示，翻译同步拆分。
- 字幕位置（上栏 / 下栏 / 左右翻译的垂直位置与左右边距）、描边宽度、注音描边、翻译描边、
  高光带、阴影、发光、配色都可以单独调；注音与罗马音默认不跟随走字变色，可以在设置里打开。
- 不显示词条卡片；导出时不出现控制栏、进度条与右侧歌词列表，正好当 MV 的字幕层。
- 罗马音默认隐藏，可在右键菜单中打开；开关按歌曲保存，刷新与导出视频都会保持一致。

两种样式都能给歌词、注音、罗马音、翻译分别选字体与字号（日文 5 种、中文 5 种）：默认样式
两种样式都默认日文圆体，中文都默认霞鹜文楷。背景的压暗与模糊强度两套样式
也各自保存。

### 歌词也可以改

- **双击当前歌词行**进入编辑：日文歌词、中文翻译分别一个输入框；回车或点击空白处保存，`Esc` 放弃。
- 只改翻译不会丢失逐字注音与高亮；**改日文原文后**会按新文本重新分词，仍然标注假名注音、
  罗马音，时间轴按本句时长重新估算（不再是原来的逐字数据）。
- 想改读音，在编辑框里写 `[汉字](读音)`，例如 `[明日](あす)`；只标注词里的一部分也可以
  （如 `[抱](da)い`），其余送假名的读音会保留。
- 把歌词与翻译都清空后，这一句照常播放，只是不显示文字和高亮。

### 词条卡与句型卡

每句最多 4 张卡，语法命中占一席。选词优先高阶（同句内先挑 JLPT 更高的词），但展示顺序
仍按出现顺序；落在句型范围内的词不会重复出卡。

词典约 **34,600 条**（其中 **18,100+** 条带 JLPT 分级），语法句型 **180 条**。

- **双击卡片**进入编辑：词条卡的词条、读音、罗马音、词性、JLPT、中文释义与歌中形，
  以及句型卡的句型名、等级、释义与例句，所有文字都能改。
- **拖动排序**：按住卡片左右拖，其余卡片实时让位，松手即定，顺序按当前句保存。
- **右键卡片**可以加入生词本或删除这张卡片（有确认提示）；**右键空白处**会弹出菜单，
  可新建词条卡片、隐藏 / 显示整首歌的词条卡片与翻译，已满 4 张时会提示先删一张。
  菜单会随点击位置自动避开窗口边缘，靠近底部时向上展开。

所有修改都按「歌 + 句」存进数据集，下次打开还在，也会带进导出的视频。

### 自定义 API（实验性）

设置 →「实验性功能」→「自定义 API 接入」可以接入任意 OpenAI 兼容端点（OpenAI、DeepSeek、
Moonshot、硅基流动、本地 Ollama / LM Studio 等），用外部 LLM 为当前曲目生成词条卡片或
中文翻译。

- 填写 Base URL（到 `/v1` 一级）、API Key 与模型 ID；**单击**模型 ID 选择框会向上游拉取
  可用模型列表，**双击**则进入编辑状态，可输入任意模型 ID。推理强度按上游支持的取值填写，
  可留空。
- 点「测试」确认连接可用后，再点「生成词条卡片」或「生成翻译」。生成按批写回当前歌曲，
  每收到一批就落盘，长歌可以边生成边看到结果。
- 生成结果整行生效：每行至多 4 张卡片，会替换该行原有的自动卡片、手工卡片、语法卡与翻译；
  点词查词、生词本以及分享卡里的生词也会同步使用这份结果。
- 歌词只发送到你填写的地址，不经过本项目的中转；API Key 只保存在本机设置里，
  导出诊断包时会自动脱敏。

### 歌词分享卡片

歌词列表 →「分享卡片」。整首或单句、六套版式、封面取色、振假名 / 罗马音 / 翻译、
日期 / 进度条 / 圆形二维码 / 生词卡，感言与签名可以写在卡片底部；导出 1080、1620、2160 px
的 PNG。封面、配色与版式都能在预览里实时调整，所有处理都在本机完成。生词卡取自当前舞台上
的词条卡（含 LLM 生成与手动修改的结果），显示词条原形与原形读音。

点击「保存 PNG」后，图片统一写入应用目录的 `exports/`（与导出的视频放在一起），桌面窗口
与浏览器打开时行为一致；保存完成后会出现「打开文件夹」按钮，可直接定位到图片所在位置。

歌词分享卡片的设计与实现部分参考了[lyric-card-generator](https://github.com/spacedge/lyric-card-generator)。

---

## 导出视频

导航栏「导出视频」把当前这首渲染成 MP4，音频直接混流，不重新编码音轨。

- **三种预设**：横屏 1080p、竖屏 1080p、4K 横屏，全部 **60fps**；4K 复用 1080p 版面，
  按 2 倍设备像素原生渲染 3840×2160（文字与描边按 4K 直接栅格化，不是 1080p 截图放大）。
- 逐帧渲染而不是录屏：按时间逐帧截图、单次编码，同一首歌导出两次结果一致，慢机器也不会截掉尾巴。
- 只导出片段（起止时间）可选；「导出记录」里能打开所在文件夹或删除。
- 成片时长与片尾谢幕卡都按**音频实际时长**计算，不是歌词时间轴长度——两者常常差几十秒。
- **自定义背景**：图片直接作为背景；视频在首次导出时生成一份只供渲染使用的短 GOP 缓存
  （不替换应用内播放的原片，换背景会自动更新）。4K 导出会保留最高 3840×2160 的背景源。
  导出会尽量使用 GPU 合成，背景视频改用短 GOP 代理后再逐帧定位，减少多页并行时的解码与
  CPU 压力。
- **同时渲染页数**（设置 →「导出」）：默认 **3**，可调 1–10。调大通常更快，但更占 CPU、
  GPU 与内存；使用背景视频、4K 导出或机器出现卡顿、风扇狂转、进度长时间不动时，建议降到
  1–2。正在跑语音识别（自定义歌词）时程序会自动降为 1 页，避免两边抢 CPU。

点「导出视频」会先**检查导出环境**：Playwright 运行库、能启动的 Chromium 内核浏览器、ffmpeg
三者缺一即弹出诊断，给出一键「自动修复」或「安装 Chromium 扩展包」的入口，而不是只报一句
「导出不可用」。

不一定是 Google Chrome，**任何 Chromium 内核浏览器都行**（Windows 自带的 Edge、Brave、
Vivaldi、360、QQ 等）。浏览器路径可用 `UTALEARN_CHROME` 指定，否则按顺序探测：
环境变量 → `browsers/` 扩展包 → Playwright 缓存 → 各常见安装路径 → PATH。

导出实际只依赖**三样东西**：`playwright` 这个 Python 包（驱动浏览器、逐帧截图）、
任意 Chromium 内核浏览器（渲染画面）、`bin/` 里的 ffmpeg（编码 x264 并混流音频）。
现在走的是逐帧渲染而不是录屏，Playwright 自带的录制组件缺不缺都不影响导出；
缺浏览器就自动修复或装 `UtaLearnNext-chromium.zip`，缺 playwright 包由自动修复补装。

---

## 扩展包

两个扩展包都不随核心包分发，也都不锁版本；在应用里对应的位置点一下就自动下载安装到
`models/` 或 `browsers/`，装完按提示重启即可。

| 扩展包                           | 什么时候需要                              | 应用内入口                 |
| -------------------------------- | ----------------------------------------- | -------------------------- |
| `UtaLearnNext-chromium.zip`      | 没有 Chromium 内核浏览器，却要导出视频    | 「导出视频」的环境检查弹窗 |
| `UtaLearnNext-custom-lyrics.zip` | 要用自定义歌词（whisper 对齐 / 自动翻译） | 「自定义歌词」面板顶部     |

也可以从[发行版页面](https://github.com/HaneWari/uta-learn-next/releases/latest)手动下载，
**解压到应用根目录**得到 `models/`（内含 `whisper-small/` 与 `translate-ja-zh/`）或
`browsers/`，然后重启应用。

---

## 设置与数据

设置分八组：播放与显示 / 歌词与卡片 / 快捷键 / 导出 / 网络与扩展包 / 数据与恢复 / 实验性功能 / 应用与关于。
其中值得一提的：

- **主题**跟随系统 / 浅色 / 深色；**页面缩放** 80%–150%，字幕跟随缩放。
- **助词读法**（按发音 / 按字面）与**长音写法**（ou / 长音符号 / oo）改完对已生成的歌立即生效。
- **导出**：默认预设与「同时渲染页数」（默认 3，可调 1–10；背景视频与 4K 更吃硬件，卡顿就调低）。
- **网络**可选自动 / 系统 / 手动 / 关闭代理，附「测试连接」。
- **实验性功能**：自定义 API 接入（用外部 LLM 生成词条卡片与中文翻译，见上文）。
- **应用与关于**里可以检查更新、导出诊断包、回退到上一个版本。

**更新**：检测到新版本时导航栏会出现「可更新」按钮，补丁约几 MB 到十几 MB，下载后重启换入；
旧版本保留在 `app.prev/`，随时可以退回。换成不同运行时的大版本会提示下载完整包。

**匿名统计**默认开启、随时可关：每天最多一次，只发随机安装 ID、版本号与系统大版本，
不含歌名、歌词、路径、搜索词或任何使用行为。详见 [PRIVACY.md](PRIVACY.md)。

**诊断包**一键收集环境、日志与设置（不含音频、歌词和个人信息），方便反馈问题。

运行数据都在应用目录里：

| 路径                              | 内容                                         |
| --------------------------------- | -------------------------------------------- |
| `localdata/<歌名>/song_data.json` | 时间轴、词元、词条卡、编辑记录（数据集本体） |
| `localdata/<歌名>/audio.*`        | 该数据集的音频                               |
| `localdata/_uploads/`             | 上传的原始音频（可清理）                     |
| `localdata/settings.json`         | 设置                                         |
| `localdata/logs/`                 | 日志，2 MB 滚动保留 5 份                     |
| `models/` `browsers/`             | 两个扩展包解出来的内容                       |
| `exports/`                        | 导出的 MP4 与分享卡                          |

---

## 预装曲目

完整包附带一首开箱即用的示例曲「花鳥風月」，第一次启动就能体验逐字高亮、注音、罗马音、
翻译、词条卡与分享卡片。

- 作词 / 作曲 / 演唱：[mastin.channel](https://mastinchannel.com/kachou-fugetsu/)
- 许可：著作权免费，可用于 YouTube 与商业用途，原作者不要求署名

本应用仍在此署名，感谢 mastin.channel 提供这首作品。曲目数据由项目内的 whisper + 假名对齐
流程生成，中文翻译为本项目校对。

---

<details>
<summary><strong>开发者：从源码运行</strong>（需要 Python 3.12+、Node.js 18+、PATH 里的 ffmpeg）</summary>

```bash
# Windows
dev.cmd              # 需要时才构建，单进程起在 :8000
dev.cmd --rebuild    # 强制重新构建前端

# macOS / Linux
./dev.sh             # 同上
./dev.sh --dev       # 前端走 vite :5173 热更新，API 仍在 :8000
```

首次运行会自动装依赖并构建前端，之后秒开；浏览器打开 <http://localhost:8000/>。

```bash
cd backend && python -m uvicorn main:app --reload --port 8000   # 后端热重载
cd frontend && npm run dev                                       # 前端 vite 开发服
python desktop.py --port 8000                                    # 桌面窗口（服务在同一进程）
```

质量检查与 CI 一致：

```bash
cd backend  && python -m ruff check . && python -m pytest
cd frontend && npx eslint src && npx tsc --noEmit && npm test && npm run build
```

</details>

<details>
<summary><strong>自己打包发行版</strong></summary>

```bash
python tools/build_portable.py                 # 核心包 + chromium 扩展包
python tools/build_portable.py --no-chromium   # 只出核心包
python tools/build_portable.py --custom-pack   # 只出自定义歌词扩展包
python tools/build_portable.py --no-zip        # 只生成文件夹
python tools/build_portable.py --out D:/build  # 换构建目录（磁盘空间不够时用）
python tools/build_portable.py --patch-from 2.0.0   # 顺带产出自动更新补丁
python tools/build_portable.py --cache-dir D:/cache # 指定下载缓存目录
python tools/build_portable.py --addon-dir D:/packs # 指定扩展包输出目录
```

构建下载缓存（Python 嵌入包、get-pip 等）只用于打包，不会打进应用 ZIP，可以随时删除或
用 `--cache-dir` 移出构建目录；若构建目录旁存在 `static/`，脚本会默认复用
`static/cache`、`static/ffmpeg` 并把扩展包输出到 `static/`。

ffmpeg 用的是 **essentials（精简）构建**：静态链接、单个约 104 MB（全量版要 218 MB），
仍包含本应用需要的 `libx264`、`aac`、常见音频解码器与 `fps/setpts/tpad` 滤镜。

</details>

---

## 环境变量

| 变量                 | 默认                     | 说明                                            |
| -------------------- | ------------------------ | ----------------------------------------------- |
| `DATA_DIR`           | 应用目录下的 `localdata` | 数据集目录                                      |
| `EXPORT_DIR`         | 应用目录下的 `exports`   | 成片输出目录                                    |
| `UTALEARN_CHROME`    | 自动探测                 | 导出用的 Chromium 路径                          |
| `UTALEARN_BASE_URL`  | 由当前请求推导           | 导出时无头浏览器访问本服务的地址                |
| `UTALEARN_TELEMETRY` | 跟随设置                 | 设为 `0` 关闭匿名统计                           |
| `UTALEARN_DEV`       | 未设置                   | 设为 `1` 进入开发模式（关闭统计、放开本地校验） |

---

## 许可与署名

本项目以 **GNU General Public License v3.0** 发布，全文见 [`LICENSE`](LICENSE)。

`backend/app/qrc_des.py` 是从 [LDDC](https://github.com/chenmozhijin/LDDC)（GPL-3.0）移植的
QQ 音乐 QRC 解密实现，它随本项目分发，因此整个项目按 GPL-3.0 授权。若你需要闭源分发，
必须自行移除该文件与 QQ 音乐歌词源（酷狗走独立实现，Lrclib 无需解密）。

随仓库分发的词典数据 `backend/app/data/jadict.json` 是
[Tomoshi 日语词典开放数据层](https://github.com/tomoshi-app/tomoshi-dict-data) 的衍生作品
（CC BY-SA 4.0），其上游为 JMdict / KANJIDIC2（© Electronic Dictionary Research and
Development Group，CC BY-SA）。该数据文件同样按 **CC BY-SA 4.0** 分发，署名见上。

本项目在 [utalearn](https://github.com/rafaelanobre/utalearn) 基础上开发而来。
日语形态素分析使用 [fugashi](https://github.com/polm/fugashi) + UniDic；
语音识别使用 [faster-whisper](https://github.com/SYSTRAN/faster-whisper)；
日→中翻译使用 [opus-mt-ja-zh](https://huggingface.co/Helsinki-NLP/opus-mt-ja-zh) 的 int8 版本；
歌词分享卡片的设计与实现部分参考了[lyric-card-generator](https://github.com/spacedge/lyric-card-generator),欢迎关注[原作者个人网站](https://sw0721.me) （www.sw0721.me）谢谢喵。

界面与词条卡片固定使用随包分发的 [霞鹜文楷 Lite](https://github.com/lxgw/LxgwWenKai-Lite)，
日文 UI 文字固定使用随包的 [Klee One](https://github.com/fontworks-fonts/Klee)，
字幕可选日文黑体 [Noto Sans JP](https://github.com/notofonts/noto-cjk)、
明朝 [Noto Serif JP](https://github.com/notofonts/noto-cjk)、
圆体 [M PLUS Rounded 1c](https://github.com/google/fonts/tree/main/ofl/mplusrounded1c)
与手写 [Zen Kurenaido](https://github.com/googlefonts/zen-kurenaido)，均随包分发。
以上字体均为 SIL Open Font License 1.1，许可证全文见 `frontend/public/fonts/` 下的
`OFL.txt`、`KleeOne-OFL.txt`、`Noto-OFL.txt`、`MPLUSRounded1c-OFL.txt` 与
`ZenKurenaido-OFL.txt`。

歌词内容来自 QQ 音乐、酷狗、Lrclib，仅用于个人学习，请遵守各来源的服务条款；
分发由本工具生成的、包含受版权保护歌词的数据集可能构成侵权。
