# gdfmt

[English](README.md)

gdfmt 是用 Rust 编写的 GDScript 格式化工具，可在命令行和 VS Code 中使用。它会验证格式化结果，并提供 Node.js 和 WebAssembly API。

## 快速开始

使用 Cargo 安装命令行工具。

```sh
cargo install gdfmt_cli --locked
```

在 Godot 项目目录中按需运行以下命令。

```sh
gdfmt --check .  # 检查格式，不写入文件
gdfmt .          # 原地格式化文件
```

也可以用 pnpm 单次运行检查。

```sh
pnpm dlx @gdfmt/gdfmt@latest --check .
```

## 文档

配置选项、编辑器集成和 API 参考见 [gdfmt 中文文档站](https://gdfmt.ntnyq.dev/zh/)。
