# dshgo-terminal

在 DSH Go 中打开原生终端，下载并使用 Alpine、Debian 或 Ubuntu Base。支持切换下载源、查看进度和 SHA-256 校验。

**[下载 v1.0.0（ZIP）](https://github.com/hooin2036/dshgo-terminal/releases/download/v1.0.0/dshgo-terminal-1.0.0.zip)** · [查看所有版本](https://github.com/hooin2036/dshgo-terminal/releases)

## 安装

解压 ZIP，在 DSH Go 本机终端进入解压后的 `dshgo-terminal` 目录，首次安装时运行：

```sh
P="${DSH_HOME:-$HOME/.dsh}/dsh-go/plugins/dshgo-terminal"
mkdir -p "$(dirname "$P")" && mkdir "$P" &&
  cp -R lib package.json cordis.patch.yml LICENSE "$P/" &&
  dsh plugin --profile web add "$P"
```

## 使用

- **本机终端**：点对话输入框上方的「终端」。
- **安装系统**：点「镜像」，选择下载源和版本，等待自动安装。
- **进入系统**：点「复制并打开」，在新建的本机终端标签中选择「更多 → 粘贴」，检查命令后回车。输入 `exit` 退出。

插件使用 `chroot` 运行 Linux 根文件系统，不是 Docker 或安全沙箱。移除系统会永久删除其中的文件，请先备份。

参考自 [jieapi/AiCode](https://github.com/jieapi/aicode) · [GPL-3.0](LICENSE)
