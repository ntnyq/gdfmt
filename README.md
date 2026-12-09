# gdfmt

[简体中文](README.zh-CN.md)

gdfmt is a Rust-based GDScript formatter for the command line and VS Code. It
validates formatted output and provides APIs for Node.js and WebAssembly.

## Quick start

Install the CLI with Cargo.

```sh
cargo install gdfmt_cli --locked
```

Run either command from your Godot project directory.

```sh
gdfmt --check .  # Check formatting without writing files
gdfmt .          # Format files in place
```

With pnpm, you can run a one-off check.

```sh
pnpm dlx @gdfmt/gdfmt@latest --check .
```

## Documentation

Find configuration, editor setup and API references on the [gdfmt documentation site](https://gdfmt.ntnyq.dev/).
